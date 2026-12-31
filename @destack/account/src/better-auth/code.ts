import type { AuthContext, BetterAuthPlugin } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import type { DatabaseConnection } from "@destack/db/database";
import { Bucket } from "@destack/db";
import type { Environment } from "@destack/environment";
import type { Keyring } from "@destack/identity";
import { Digest, type DigestCrypto, schema } from "@destack/schema";
import { CODE_PATH, CODE_SIGN_IN_PATH } from "../authentication/path.ts";
import { AccountError } from "../error/error.ts";
import { refusing } from "./refusal.ts";

/** The codes one email gets, and the tries it has: three a minute each, Better Auth's own rate. */
const EMAIL_RATE = { rate: { count: 3, every: 60_000 }, burst: 3 } as const;

/** The label the key of an email's count is derived under. */
const COUNT_LABEL = "@destack/account/code";

/** The codes one network sends, and its tries: 20 a minute each, for an office on one address. */
export const NETWORK_RATE = { window: 60, max: 20 } as const;

/** The wrong tries a code takes before it ends, Better Auth's own number. */
export const CODE_TRIES = 3;

/** The paths that send and enter a code. */
const PATHS: ReadonlySet<string> = new Set([CODE_PATH, CODE_SIGN_IN_PATH]);

/** The Better Auth routes of the codes Destack does not mail. */
export const CODE_ROUTES = [
    "/email-otp/check-verification-otp",
    "/email-otp/verify-email",
    "/email-otp/request-password-reset",
    "/forget-password/email-otp",
    "/email-otp/reset-password",
    "/email-otp/request-email-change",
    "/email-otp/change-email",
];

/** What sends or enters a code: the email it belongs to. */
const CodeRequest = schema.looseObject({
    /** The email. */
    email: schema.string(),
    /** What a sent code is for. */
    type: schema.string().exactOptional(),
});

/** What counting the codes and tries of an email needs. */
export interface CodeCountOptions {
    /** The database of the counts. */
    readonly database: DatabaseConnection;
    /** The keyring the key of a count is derived from. */
    readonly keyring: Pick<Keyring, "derive">;
    /** The clock of the counts. */
    readonly environment: Pick<Environment, "clock">;
}

/** The mailed codes people sign in with. */
export const EmailCode = {
    /** Digest a code as Better Auth stores it. */
    async digest(code: string, crypto: DigestCrypto): Promise<string> {
        return await Digest.of(code, crypto);
    },

    /** Report whether a code is the live one mailed to an email, leaving it to be used. */
    async isLive(
        { email, otp }: { readonly email: string; readonly otp: string },
        find: (
            identifier: string,
        ) => Promise<{ readonly value: string; readonly expiresAt: Date } | null>,
        environment: Pick<Environment, "clock" | "crypto">,
    ): Promise<boolean> {
        // read the stored digest beside its count of tries
        const stored = await find(`sign-in-otp-${email.toLowerCase()}`);
        if (stored === null || stored.expiresAt.getTime() <= environment.clock.now()) {
            return false;
        }
        const [digest, tries = "0"] = stored.value.split(":");

        return (
            Number(tries) < CODE_TRIES &&
            digest === (await EmailCode.digest(otp, environment.crypto))
        );
    },

    /** Use up the live code mailed to an email, counting a wrong try. */
    async take(
        { email, code }: { readonly email: string; readonly code: string },
        adapter: Pick<
            AuthContext["internalAdapter"],
            | "findVerificationValue"
            | "updateVerificationByIdentifier"
            | "deleteVerificationByIdentifier"
        >,
        environment: Pick<Environment, "clock" | "crypto">,
    ): Promise<void> {
        // end the right code
        const find = (identifier: string) => adapter.findVerificationValue(identifier);
        const identifier = `sign-in-otp-${email.toLowerCase()}`;
        if (await EmailCode.isLive({ email, otp: code }, find, environment)) {
            await adapter.deleteVerificationByIdentifier(identifier);

            return;
        }

        // count the wrong try as Better Auth does
        const stored = await find(identifier);
        if (stored !== null) {
            const [digest, tries = "0"] = stored.value.split(":");
            const value = `${digest}:${Number(tries) + 1}`;
            await adapter.updateVerificationByIdentifier(identifier, { value });
        }
        throw AccountError.of(
            "CODE_UNAUTHENTICATED",
            "authentication required: the code is wrong or expired",
        );
    },

    /** Take one of the codes or tries an email has on a path. */
    async count(
        path: string,
        email: string,
        { database, keyring, environment }: CodeCountOptions,
    ): Promise<void> {
        // derive the key of the email's count
        const context = email.toLowerCase();
        const key = await keyring.derive({ label: COUNT_LABEL, context });

        // take one of its tokens
        const outcome = await Bucket.take(database, {
            ...EMAIL_RATE,
            name: `@destack/account${path}`,
            key: key.toHex(),
            now: environment.clock.now(),
        });
        if (outcome.kind === "limited") {
            throw AccountError.of(
                "CODE_RATE_EXHAUSTED",
                `path '${path}' exceeds its rate per email`,
                { retryAfter: outcome.retryAfter },
            );
        }
    },

    /** Limit the codes and tries of an email, and refuse a code that did not send. */
    plugin(options: CodeCountOptions): BetterAuthPlugin {
        return {
            id: "destack-code",
            // fail the request with its mail, which Better Auth only logs
            init: () => ({
                context: {
                    runInBackgroundOrAwait: async (work: Promise<unknown> | void) => {
                        await work;
                    },
                },
            }),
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

                            // refuse other codes, which mail only the emails of known people
                            const { email, type = "sign-in" } = asked.data;
                            if (type !== "sign-in") {
                                throw new APIError("BAD_REQUEST", {
                                    message: `code type '${type}' is unknown`,
                                });
                            }

                            // take one of the email's codes or tries
                            await refusing(() => EmailCode.count(context.path, email, options));
                        }),
                    },
                ],
            },
        };
    },
};
