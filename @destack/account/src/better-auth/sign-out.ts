import type { BetterAuthPlugin } from "better-auth";
import { createAuthMiddleware, getSessionFromCtx, isAPIError } from "better-auth/api";
import type { DatabaseConnection } from "@destack/db/database";
import { SIGN_OUT_PATH } from "../authentication/path.ts";
import { session } from "../object/session.ts";
import { refusing } from "./refusal.ts";

/** Answer a sign-out with the spaces its session signed in to, which the browser then clears. */
export function betterAuthSignOut(database: DatabaseConnection): BetterAuthPlugin {
    return {
        id: "destack-sign-out",
        hooks: {
            before: [
                {
                    matcher: isSignOut,
                    handler: createAuthMiddleware(async (context) => {
                        // end the session, refusing the sign-out when that fails
                        const { internalAdapter } = context.context;
                        const current = await getSessionFromCtx(context, { disableRefresh: true });
                        if (current !== null) {
                            await refusing(() =>
                                internalAdapter.deleteSession(current.session.token),
                            );
                        }
                        context.context.session = current;
                    }),
                },
            ],
            after: [
                {
                    matcher: isSignOut,
                    handler: createAuthMiddleware(
                        async (context) =>
                            await refusing(async () => {
                                // leave a refusal as it is
                                if (isAPIError(context.context.returned)) {
                                    return;
                                }

                                // read the ended session's spaces, none for a browser without one
                                const ended = context.context.session;
                                const row =
                                    ended === null
                                        ? undefined
                                        : await database
                                              .snapshot()
                                              .read(session.table)
                                              .findFirst({
                                                  where: {
                                                      id: session.identifier(ended.session.id),
                                                  },
                                              });

                                return context.json({ origins: row?.origins ?? [] });
                            }),
                    ),
                },
            ],
        },
    };
}

/** Report whether an endpoint is the sign-out. */
function isSignOut({ path }: { readonly path?: string | undefined }): boolean {
    return path === SIGN_OUT_PATH;
}
