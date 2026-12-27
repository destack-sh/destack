import type { BetterAuthPlugin } from "better-auth";
import { createAuthMiddleware, getSessionFromCtx, isAPIError } from "better-auth/api";
import type { DatabaseConnection } from "@destack/db/database";
import { SIGN_OUT_PATH } from "../authentication/path.ts";
import { session } from "../object/session.ts";
import { spaceSession } from "../object/space-session.ts";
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

                                // read the ended session's origins, none for a browser without one
                                const ended = context.context.session;
                                const rows =
                                    ended === null
                                        ? []
                                        : await database
                                              .snapshot()
                                              .read(spaceSession.table)
                                              .findMany({
                                                  where: {
                                                      session: {
                                                          id: session.identifier(ended.session.id),
                                                      },
                                                  },
                                              });
                                const origins = rows.flatMap((row) => row.origin ?? []);

                                return context.json({ origins: [...new Set(origins)] });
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
