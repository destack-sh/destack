import type { BetterAuthPlugin } from "better-auth";
import { createAuthEndpoint } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import type { DatabaseConnection } from "@destack/db/database";
import type { ObjectStore } from "@destack/object/server";
import { present } from "@destack/schema";
import { CLIENT_SIGN_IN_PATH } from "../authentication/path.ts";
import { AccountError } from "../error/error.ts";
import { Client, client, Phone } from "../object/client.ts";
import accountPackage from "../package.ts";
import { AccountAuthentication } from "./authentication.ts";
import { refusing } from "./refusal.ts";

/** Sign a phone's web view in by the access token of its mobile client. */
export function betterAuthClient(
    issuer: string,
    database: DatabaseConnection,
    objects: Pick<ObjectStore, "mutate" | "environment">,
): BetterAuthPlugin {
    const { environment } = objects;

    return {
        id: "destack-client",
        endpoints: {
            /** Open a session of the calling client's person, which ends with the client. */
            signInClient: createAuthEndpoint(
                CLIENT_SIGN_IN_PATH,
                { method: "POST", body: Phone, requireRequest: true },
                async (context) =>
                    await refusing(async () => {
                        // verify the client's token
                        const snapshot = database.snapshot();
                        const authentication = await AccountAuthentication.bearer(
                            context.request,
                            AccountAuthentication.universe(snapshot, issuer, environment),
                            { audience: accountPackage.id, now: environment.clock.now() },
                        );

                        // require an unrevoked mobile client of a person who signed in
                        const { client: id, assurance } = authentication?.credential ?? {};
                        const calling =
                            id === undefined || !client.identifies(id)
                                ? undefined
                                : await snapshot.read(client.table).findFirst({
                                      where: {
                                          id: client.identifier(id),
                                          kind: "mobile",
                                          revokedAt: { isNull: true },
                                      },
                                  });
                        if (calling === undefined || assurance === undefined) {
                            throw AccountError.of(
                                "SIGN_IN_UNAUTHENTICATED",
                                "authentication required: the token is not of a phone's client",
                            );
                        }

                        // update what the person's devices show of it
                        await Client.describe(objects, calling, context.body);

                        // open a session as old as the phone's sign-in, which a sensitive change confirms again
                        const { internalAdapter } = context.context;
                        const session = await internalAdapter.createSession(calling.scope, false, {
                            clientId: calling.id,
                            authenticatedAt: assurance.authenticatedAt,
                        });
                        const user = present(
                            await internalAdapter.findUserById(calling.scope),
                            "the client's person",
                        );
                        await setSessionCookie(context, { session, user });

                        return context.json({ status: true });
                    }),
            ),
        },
    };
}
