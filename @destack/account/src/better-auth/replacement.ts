import type { BetterAuthPlugin, Session } from "better-auth";
import { createAuthMiddleware } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import type { Environment } from "@destack/environment";
import { present, schema } from "@destack/schema";
import { refusing } from "./refusal.ts";

/** The random bytes of a session token: 192 bits, as many as Better Auth's 32 alphanumerics. */
const SESSION_TOKEN_BYTES = 24;

/** What a continued session takes from the sign-in, by the columns of a session. */
const SignIn = schema.looseObject({
    clientId: schema.string().nullish(),
    authenticatedAt: schema.unknown(),
    authenticationMethod: schema.unknown(),
});

/** Leave a browser one session: continue the one of the same person, and end another. */
export function betterAuthReplacement({ random }: Pick<Environment, "random">): BetterAuthPlugin {
    return {
        id: "destack-replacement",
        hooks: {
            after: [
                {
                    matcher: ({ context }) =>
                        context.newSession !== null && context.newSession !== undefined,
                    handler: createAuthMiddleware(async (context) => {
                        // leave a browser without an earlier session, and a refresh of its own
                        const { adapter, internalAdapter, session: earlier } = context.context;
                        const created = present(context.context.newSession, "the new session");
                        if (earlier === null || earlier.session.id === created.session.id) {
                            return;
                        }

                        // end the earlier session of another person, or at the sign-in of a client
                        const read = async ({ id }: Pick<Session, "id">) =>
                            SignIn.parse(
                                await adapter.findOne({
                                    model: "session",
                                    where: [{ field: "id", value: id }],
                                }),
                            );
                        const signIn = await read(created.session);
                        const { clientId } = await read(earlier.session);
                        const isSame =
                            earlier.user.id === created.user.id &&
                            (signIn.clientId ?? clientId) === clientId;
                        if (!isSame) {
                            await refusing(() =>
                                internalAdapter.deleteSession(earlier.session.token),
                            );

                            return;
                        }

                        // continue it under a new token, in place of the new session
                        const { authenticatedAt, authenticationMethod } = signIn;
                        const continued = await internalAdapter.updateSession(
                            earlier.session.token,
                            {
                                token: sessionToken(random),
                                expiresAt: created.session.expiresAt,
                                authenticatedAt,
                                authenticationMethod,
                            },
                        );
                        const session = present(continued, "the earlier session");
                        await refusing(() => internalAdapter.deleteSession(created.session.token));
                        await setSessionCookie(context, { session, user: created.user });
                    }),
                },
            ],
        },
    };
}

/** Draw the token of a session, which its browser presents. */
export function sessionToken(random: Environment["random"]): string {
    return random.bytes(SESSION_TOKEN_BYTES).toBase64({ alphabet: "base64url", omitPadding: true });
}
