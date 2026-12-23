import type { BetterAuthPlugin } from "better-auth";
import { createAuthMiddleware } from "better-auth/api";
import type { DatabaseConnection } from "@destack/db/database";
import { Bucket } from "@destack/db";
import type { Clock } from "@destack/environment";
import { schema } from "@destack/schema";
import { CODE_PATH, CODE_SIGN_IN_PATH } from "../authentication/path.ts";
import { AccountError } from "../error/error.ts";
import { BetterAuthRefusal } from "./refusal.ts";

/** The codes one email gets, and the tries it has: three a minute each, Better Auth's own rate. */
const EMAIL_RATE = { rate: { count: 3, every: 60_000 }, burst: 3 } as const;

/** The codes one network sends, and its tries: 20 a minute each, for an office on one address. */
export const NETWORK_RATE = { window: 60, max: 20 } as const;

/** The paths that send and enter a code. */
const PATHS: ReadonlySet<string> = new Set([CODE_PATH, CODE_SIGN_IN_PATH]);

/** What sends or enters a code: the email it belongs to. */
const CodeRequest = schema.looseObject({
    /** The email. */
    email: schema.string(),
});

/** The mailed codes people sign in with. */
export const EmailCode = {
    /** Limit the codes an email gets and the tries it has, across all networks. */
    plugin(database: DatabaseConnection, clock: Pick<Clock, "now">): BetterAuthPlugin {
        return {
            id: "destack-code",
            hooks: {
                before: [
                    {
                        matcher: (context) => PATHS.has(context.path ?? ""),
                        handler: createAuthMiddleware(async (context) => {
                            // leave a request without an email to its endpoint, which refuses it
                            const asked = CodeRequest.safeParse(context.body);
                            if (!asked.success) {
                                return;
                            }

                            // take one of the email's codes or tries
                            const outcome = await Bucket.take(database, {
                                ...EMAIL_RATE,
                                name: `@destack/account${context.path}`,
                                key: asked.data.email.toLowerCase(),
                                now: clock.now(),
                            });
                            if (outcome.kind === "limited") {
                                throw BetterAuthRefusal.answer(
                                    AccountError.of(
                                        "CODE_RATE_EXHAUSTED",
                                        `path '${context.path}' exceeds its rate per email`,
                                        { retryAfter: outcome.retryAfter },
                                    ),
                                );
                            }
                        }),
                    },
                ],
            },
        };
    },
};
