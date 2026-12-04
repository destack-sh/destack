import type { BetterAuthPlugin } from "better-auth";
import { createAuthEndpoint, getSessionFromCtx } from "better-auth/api";
import type { Clock } from "@destack/environment";
import type { DatabaseConnection } from "@destack/db/database";
import { present } from "@destack/schema";
import { UNIVERSE_PAGES, type UniverseOrigin } from "../address/address.ts";
import { Directory } from "../client/directory.ts";
import { HOME_LOCATION_PATH } from "../authentication/path.ts";
import { HomeLocation } from "../authentication/request.ts";
import { AccountError } from "../error/error.ts";
import { refusing } from "./refusal.ts";
import { account, Account, HOME_INSTALLATION, HOME_SPACE } from "../object/account.ts";

/** Locate a person's Home: where it answers in their personal account's home space. */
export const HomeLocator = {
    /** Read where a person's Home answers, starting until its machine reports it serving. */
    async locate(
        userId: string,
        database: DatabaseConnection,
        universe: UniverseOrigin,
        now: number,
    ): Promise<HomeLocation> {
        // find the machine answering for the person's home space
        const accountId = Account.personal(userId);
        const snapshot = database.snapshot();
        const located = await new Directory(snapshot).serving(Account.home(accountId), now);
        if (located?.status !== "serving") {
            return { status: "starting" };
        }

        // address Home's installation origin in the home space of the person's account
        const owner = await snapshot.read(account.table).findFirst({ where: { id: accountId } });
        const handle = present(owner, `the account of ${userId}`).handle;
        const origin = { name: HOME_INSTALLATION, space: HOME_SPACE, handle };

        return { status: "serving", url: `${universe.installation(origin, located.url)}/` };
    },

    /** Serve where the signed-in person's Home answers, sending a page load straight there. */
    plugin(database: DatabaseConnection, clock: Clock, universe: UniverseOrigin): BetterAuthPlugin {
        return {
            id: "destack-home",
            endpoints: {
                /** Report where the signed-in person's Home answers. */
                locateHome: createAuthEndpoint(
                    HOME_LOCATION_PATH,
                    { method: "GET" },
                    async (context) =>
                        await refusing(async () => {
                            // send a signed-out page load to sign in, and refuse a signed-out call
                            const isPageLoad =
                                context.request?.headers.get("sec-fetch-mode") === "navigate";
                            const session = await getSessionFromCtx(context);
                            if (session === null && isPageLoad) {
                                throw context.redirect(
                                    `${universe.origin}${UNIVERSE_PAGES.signIn}`,
                                );
                            } else if (session === null) {
                                throw AccountError.of(
                                    "SIGN_IN_UNAUTHENTICATED",
                                    "authentication required: the person is not signed in",
                                );
                            }
                            const located = await HomeLocator.locate(
                                session.user.id,
                                database,
                                universe,
                                clock.now(),
                            );

                            // send a page load to a serving Home, else to the start page, which waits for it
                            if (isPageLoad) {
                                throw context.redirect(
                                    located.status === "serving"
                                        ? located.url
                                        : `${universe.origin}/`,
                                );
                            }

                            return context.json(HomeLocation.parse(located));
                        }),
                ),
            },
        };
    },
};
