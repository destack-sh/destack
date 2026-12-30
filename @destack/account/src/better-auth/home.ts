import type { BetterAuthPlugin } from "better-auth";
import { createAuthEndpoint, getSessionFromCtx } from "better-auth/api";
import { type Clock, Deadline, type Environment } from "@destack/environment";
import type { DatabaseConnection } from "@destack/db/database";
import { present } from "@destack/schema";
import type { UniverseOrigin } from "../address/address.ts";
import { Directory } from "../client/directory.ts";
import { HOME_LOCATION_PATH } from "../authentication/path.ts";
import { HomeLocation } from "../authentication/request.ts";
import { AccountError } from "../error/error.ts";
import { refusing } from "./refusal.ts";
import { account, Account, HOME_SPACE } from "../object/account.ts";
import { placement, Placement } from "../object/placement.ts";

/** Locate a person's Home: where it answers in their personal account's home space. */
export const HomeLocator = {
    /** Read where a person's Home answers, starting until a machine has served it once. */
    async locate(
        userId: string,
        database: DatabaseConnection,
        universe: UniverseOrigin,
        now: number,
    ): Promise<HomeLocation> {
        // read the placement of the person's home space
        const accountId = Account.personal(userId);
        const homeId = Account.home(accountId);
        const snapshot = database.snapshot();
        const placed = await snapshot
            .read(placement.table)
            .findFirst({ where: { space: { id: homeId } } });

        // find the machine answering for a home that served before
        const located =
            placed === undefined || Placement.isUnserved(placed)
                ? undefined
                : await new Directory(snapshot).serving(homeId, now);
        if (located === undefined) {
            return { status: "starting" };
        }

        // address the origin of the person's home space
        const owner = await snapshot.read(account.table).findFirst({ where: { id: accountId } });
        const handle = present(owner, `the account of ${userId}`).handle;
        const origin = { space: HOME_SPACE, handle };

        return { status: "serving", url: `${universe.space(origin, located.url)}/` };
    },

    /** Wait until a machine serves a person's Home, or until the request's time is up. */
    async waitServing(
        userId: string,
        database: DatabaseConnection,
        environment: Environment,
    ): Promise<void> {
        // follow the placements of the person's own account from now on
        const accountId = Account.personal(userId);
        const homeId = Account.home(accountId);
        const { clock, telemetry } = environment;
        const deadline = Deadline.request(telemetry.context.active(), clock);
        const { log } = database;
        const { sequence } = await log.position();
        const placements = log.follow(
            { tables: [placement.table], scopes: [accountId], after: sequence },
            deadline.signal,
        );
        const isUnserved = async () => {
            const placed = await database
                .snapshot()
                .read(placement.table)
                .findFirst({ where: { space: { id: homeId } } });

            return placed === undefined || Placement.isUnserved(placed);
        };

        // wait until a machine serves it, then until that machine answers
        try {
            while (await isUnserved()) {
                await placements.next();
            }
            await new Directory(database.snapshot()).waitPlaced(homeId, clock, deadline.signal);
        } catch (error) {
            if (!Deadline.isPassed(deadline.signal)) {
                throw error;
            }
        }
    },

    /** Serve where the signed-in person's Home answers to a call. */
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
                            // refuse a signed-out call, as the authenticator answers page loads
                            const session = await getSessionFromCtx(context);
                            if (session === null) {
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

                            return context.json(HomeLocation.parse(located));
                        }),
                ),
            },
        };
    },
};
