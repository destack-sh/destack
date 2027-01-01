import type { BetterAuthPlugin } from "better-auth";
import {
    createAuthEndpoint,
    createAuthMiddleware,
    getSessionFromCtx,
    sensitiveSessionMiddleware,
} from "better-auth/api";
import {
    deleteSessionCookie,
    expireCookie,
    parseCookies,
    setSessionCookie,
} from "better-auth/cookies";
import type { Select } from "@destack/db";
import { present, schema } from "@destack/schema";
import {
    Challenge,
    FactorEnrollment,
    type FactorOptions,
    FactorStore,
} from "../authentication/factor.ts";
import {
    CALLBACK_PATH,
    CLIENT_SIGN_IN_PATH,
    CODE_SIGN_IN_PATH,
    FACTOR_ENROLLMENT_PATH,
    FACTOR_PATH,
    FACTOR_REQUEST_PATH,
    FACTOR_VERIFICATION_PATH,
    RECOVERY_CODES_PATH,
} from "../authentication/path.ts";
import {
    EmailAnswer,
    FactorAnswer,
    FactorRegistration,
    PasskeyChallenge,
} from "../authentication/request.ts";
import { refusal } from "../authentication/passkey.ts";
import { ANSWER_MILLISECONDS, late, VerificationStore } from "../authentication/verification.ts";
import { AccountError } from "../error/error.ts";
import { challenge } from "../object/challenge.ts";
import { FACTOR_KINDS } from "../object/factor.ts";
import { Session } from "../object/session.ts";
import { betterAuthModel } from "./adapter.ts";
import { EmailCode } from "./code.ts";
import { refusing } from "./refusal.ts";

/** The paths whose sessions follow a complete sign-in, which asks no second step. */
const COMPLETE_PATHS: ReadonlySet<string> = new Set([
    FACTOR_VERIFICATION_PATH,
    CLIENT_SIGN_IN_PATH,
]);

/** The cookie with the token of a sign-in's second step. */
const CHALLENGE_COOKIE = "challenge";

/** The cookie with the challenge a passkey answers and when it lapses. */
const PASSKEY_COOKIE = "passkey";

/** A passkey's challenge as its cookie has it. */
const PasskeyRequest = PasskeyChallenge.extend({
    /** When it lapses. */
    expiresAt: schema.number().int(),
});

/** What the factors' endpoints need. */
export interface FactorPluginOptions extends FactorOptions {
    /** The page a sign-in's challenge is answered on. */
    readonly challengeUri: string;
}

/** Add factors, confirm a person by them, and require them after a first-factor sign-in. */
export function betterAuthFactor(options: FactorPluginOptions): BetterAuthPlugin {
    const { environment } = options;
    const verifications = new VerificationStore(options.database, environment);

    return {
        id: "destack-factor",
        schema: { challenge: betterAuthModel(challenge) },
        endpoints: {
            /** Begin a new factor of the signed-in person, answering what their device needs. */
            enrollFactor: createAuthEndpoint(
                FACTOR_ENROLLMENT_PATH,
                {
                    method: "POST",
                    body: schema.object({ kind: schema.enum(FACTOR_KINDS) }),
                    use: [sensitiveSessionMiddleware],
                },
                async (context) =>
                    refusing(async () => {
                        // store what the first answer is checked against
                        const { session, user: person } = context.context.session;
                        const factors = new FactorStore(person.id, options);
                        const store = (enrollment: FactorEnrollment) =>
                            verifications.store(
                                enrollmentKey(session.id),
                                JSON.stringify(enrollment),
                            );

                        // ask for a new passkey, or draw a secret for an app
                        if (context.body.kind === "passkey") {
                            const known = await factors.list("passkey");
                            const creation = await options.party.creation(person, known);
                            const { challenge: asked } = creation;
                            await store({ kind: "passkey", challenge: asked });

                            return context.json({ kind: "passkey" as const, creation });
                        } else {
                            const { secret, uri } = await factors.secret(person.email);
                            await store({ kind: "authenticator", secret });

                            return context.json({ kind: "authenticator" as const, uri });
                        }
                    }),
            ),

            /** Add the begun factor by its first answer, which confirms the person too. */
            createFactor: createAuthEndpoint(
                FACTOR_PATH,
                {
                    method: "POST",
                    body: schema.object({
                        /** The title the person knows the factor by. */
                        title: schema.string().trim().min(1),
                        /** The factor's first answer. */
                        answer: FactorRegistration,
                    }),
                    use: [sensitiveSessionMiddleware],
                },
                async (context) =>
                    refusing(async () => {
                        // check the answer against the begun factor
                        const { session, user: person } = context.context.session;
                        const factors = new FactorStore(person.id, options);
                        const key = enrollmentKey(session.id);
                        const begun: unknown = JSON.parse(await verifications.read(key));
                        const enrollment = FactorEnrollment.parse(begun);
                        const { answer, title } = context.body;
                        const checked = await factors.register(answer, enrollment);

                        // take the begun factor once, then add it
                        await verifications.take(key);
                        const { session: signIn } = await Session.read(
                            session.id,
                            options.database,
                            environment.clock.now(),
                        );
                        const recoveryCodes = await factors.add(title, checked, signIn);
                        await confirm(
                            context,
                            options,
                            session.token,
                            answer.kind === "passkey" ? "webauthn" : "totp",
                        );

                        return context.json(recoveryCodes === undefined ? {} : { recoveryCodes });
                    }),
            ),

            /** Replace the signed-in person's recovery codes. */
            renewRecoveryCodes: createAuthEndpoint(
                RECOVERY_CODES_PATH,
                { method: "POST", use: [sensitiveSessionMiddleware] },
                async (context) =>
                    refusing(async () => {
                        const { user: person } = context.context.session;
                        const recoveryCodes = await new FactorStore(person.id, options).renew();

                        return context.json({ recoveryCodes });
                    }),
            ),

            /** Ask for a passkey's answer: a person's own, or any in a signed-out browser. */
            requestPasskey: createAuthEndpoint(
                FACTOR_REQUEST_PATH,
                { method: "POST" },
                async (context) =>
                    refusing(async () => {
                        // ask for the passkeys of a known person
                        const current = await getSessionFromCtx(context);
                        const pending =
                            current === null ? await readChallenge(context, options) : undefined;
                        const userId = current?.user.id ?? pending?.userId;
                        const known =
                            userId === undefined
                                ? []
                                : await new FactorStore(userId, options).list("passkey");
                        const request = await options.party.request(known);

                        // sign the challenge into a cookie, as anybody may ask for one
                        const asked = {
                            challenge: request.challenge,
                            expiresAt: environment.clock.now() + ANSWER_MILLISECONDS,
                        } satisfies schema.Infer<typeof PasskeyRequest>;
                        const cookie = context.context.createAuthCookie(PASSKEY_COOKIE, {
                            maxAge: ANSWER_MILLISECONDS / 1000,
                        });
                        await context.setSignedCookie(
                            cookie.name,
                            JSON.stringify(asked),
                            context.context.secret,
                            cookie.attributes,
                        );

                        return context.json(request);
                    }),
            ),

            /** Confirm the person of a session, or sign a person in, by an answer. */
            verifyFactor: createAuthEndpoint(
                FACTOR_VERIFICATION_PATH,
                { method: "POST", body: schema.union([FactorAnswer, EmailAnswer]) },
                async (context) =>
                    refusing(async () => {
                        // confirm the signed-in person
                        const answer = context.body;
                        const current = await getSessionFromCtx(context);
                        if (answer.kind === "email") {
                            await confirmByEmail(context, options, answer.code, current);

                            return context.json({ status: true });
                        } else if (current !== null) {
                            const factors = new FactorStore(current.user.id, options);
                            const asked = await readPasskeyChallenge(context, options, answer);
                            const method = await factors.accept(answer, asked);
                            await confirm(context, options, current.session.token, method);

                            return context.json({ status: true });
                        }

                        // find the person: of the sign-in's first step, or of the passkey
                        const pending = await readChallenge(context, options);
                        const userId = pending?.userId ?? passkeyPerson(answer);
                        if (userId === undefined) {
                            throw AccountError.of(
                                "CHALLENGE_UNAUTHENTICATED",
                                "authentication required: missing second step",
                            );
                        }

                        // accept the answer, ending the sign-in's first step
                        const asked = await readPasskeyChallenge(context, options, answer);
                        const method = await new FactorStore(userId, options).accept(answer, asked);
                        const { adapter, internalAdapter } = context.context;
                        if (pending !== undefined) {
                            const where = [{ field: "id", value: pending.id }];
                            await adapter.delete({ model: "challenge", where });
                            expireCookie(
                                context,
                                context.context.createAuthCookie(CHALLENGE_COOKIE),
                            );
                        }

                        // sign the person in
                        const session = await internalAdapter.createSession(userId, false, {
                            authenticatedAt: environment.clock.now(),
                            authenticationMethod: method,
                        });
                        const person = present(
                            await internalAdapter.findUserById(userId),
                            "the factor's person",
                        );
                        await setSessionCookie(context, { session, user: person });

                        return context.json({ status: true });
                    }),
            ),
        },
        hooks: {
            after: [
                {
                    matcher: ({ path }) => path === undefined || !COMPLETE_PATHS.has(path),
                    handler: createAuthMiddleware(async (context) => {
                        // leave a response without a new session, such as a refresh of the request's own
                        const created = context.context.newSession;
                        const sessionCookie = context.context.authCookies.sessionToken.name;
                        const cookies = parseCookies(context.headers?.get("cookie") ?? "");
                        const [incoming] = (cookies.get(sessionCookie) ?? "").split(".");
                        if (created === null || created.session.token === incoming) {
                            return undefined;
                        }

                        // leave a sign-in of a person without an authenticator app
                        const factors = new FactorStore(created.user.id, options);
                        if ((await factors.list("authenticator")).length === 0) {
                            return undefined;
                        }

                        // replace the first factor's session with a challenge for the second
                        const { internalAdapter, session: earlier } = context.context;
                        deleteSessionCookie(context, true);
                        await internalAdapter.deleteSession(created.session.token);

                        // end the browser's earlier session, whose cookie went too
                        if (earlier !== null) {
                            await internalAdapter.deleteSession(earlier.session.token);
                        }

                        // ask the browser for the second factor
                        context.context.setNewSession(null);
                        const issued = await Challenge.issue(environment);
                        await context.context.adapter.create({
                            model: "challenge",
                            data: {
                                userId: created.user.id,
                                digest: issued.digest,
                                expiresAt: issued.expiresAt,
                            },
                        });
                        const cookie = context.context.createAuthCookie(CHALLENGE_COOKIE, {
                            maxAge: Math.floor((issued.expiresAt - environment.clock.now()) / 1000),
                        });
                        await context.setSignedCookie(
                            cookie.name,
                            issued.token,
                            context.context.secret,
                            cookie.attributes,
                        );

                        // send a provider's callback on to the second step's page
                        if (context.path.startsWith(CALLBACK_PATH)) {
                            const page = new URL(options.challengeUri);
                            const location = context.context.responseHeaders?.get("location");
                            if (location !== null && location !== undefined) {
                                page.searchParams.set("callbackURL", location);
                            }
                            throw context.redirect(page.href);
                        }

                        return context.json({ isFactorDue: true });
                    }),
                },
            ],
        },
    };
}

/** An endpoint context of the factors' routes, as Better Auth hands its endpoints. */
type FactorContext = Parameters<typeof setSessionCookie>[0];

/** Key a session's begun factor. */
function enrollmentKey(sessionId: string): string {
    return `factor-enrollment-${sessionId}`;
}

/** Read the challenge a passkey answers from its browser, none for a code. */
async function readPasskeyChallenge(
    context: FactorContext,
    { environment }: Pick<FactorOptions, "environment">,
    answer: FactorAnswer,
): Promise<string | undefined> {
    // leave a code without a challenge
    if (answer.kind !== "passkey") {
        return undefined;
    }

    // read the signed challenge
    const cookie = context.context.createAuthCookie(PASSKEY_COOKIE);
    const signed = await context.getSignedCookie(cookie.name, context.context.secret);
    expireCookie(context, cookie);
    if (signed === null || signed === false) {
        throw AccountError.of(
            "CHALLENGE_UNAUTHENTICATED",
            "authentication required: missing request of a passkey",
        );
    }

    // refuse a lapsed one
    const asked = PasskeyRequest.parse(JSON.parse(signed));
    if (asked.expiresAt <= environment.clock.now()) {
        throw late();
    }

    return asked.challenge;
}

/** Read the person a passkey says it belongs to, none for a code. */
function passkeyPerson(answer: FactorAnswer): string | undefined {
    // read the handle the passkey was created with
    const handle = answer.kind === "passkey" ? answer.assertion.response.userHandle : undefined;
    if (handle === undefined) {
        return undefined;
    }

    // refuse a handle that is no person's identifier
    const written = new TextDecoder().decode(
        Uint8Array.fromBase64(handle, { alphabet: "base64url" }),
    );
    const person = schema.identifier("user").safeParse(written);
    if (!person.success) {
        throw refusal(person.error);
    }

    return person.data;
}

/** Confirm the person of a session by a mailed code, refusing one with a factor. */
async function confirmByEmail(
    context: FactorContext,
    options: FactorOptions,
    code: string,
    current: Awaited<ReturnType<typeof getSessionFromCtx>>,
): Promise<void> {
    // require a session of a person without a factor, whose code reaches the level of a factor
    const isConfirmable =
        current !== null && (await new FactorStore(current.user.id, options).list()).length === 0;
    if (!isConfirmable) {
        throw AccountError.of(
            "CHALLENGE_UNAUTHENTICATED",
            "authentication required: a mailed code confirms a signed-in person without a factor",
        );
    }

    // count the try as one of a sign-in, then use up the code
    const { database, environment } = options;
    const { email } = current.user;
    await EmailCode.count(CODE_SIGN_IN_PATH, email, database, environment.clock);
    await EmailCode.take({ email, code }, context.context.internalAdapter, environment);
    await confirm(context, options, current.session.token, "email-otp");
}

/** Record on a session that its person was confirmed now by a method. */
async function confirm(
    context: FactorContext,
    options: FactorOptions,
    token: string,
    method: NonNullable<Session["authenticationMethod"]>,
): Promise<void> {
    await context.context.internalAdapter.updateSession(token, {
        authenticatedAt: options.environment.clock.now(),
        authenticationMethod: method,
    });
}

/** Read the sign-in a browser completes with a second step, refusing a lapsed one. */
async function readChallenge(
    context: FactorContext,
    options: FactorOptions,
): Promise<Select<typeof challenge.table> | undefined> {
    // read the token of the browser
    const { environment } = options;
    const cookie = context.context.createAuthCookie(CHALLENGE_COOKIE);
    const token = await context.getSignedCookie(cookie.name, context.context.secret);
    if (token === null || token === false) {
        return undefined;
    }

    // find the sign-in it stands for
    const digest = await Challenge.digest(token, environment.crypto);
    const pending = await context.context.adapter.findOne<Select<typeof challenge.table>>({
        model: "challenge",
        where: [{ field: "digest", value: digest }],
    });
    if (pending === null) {
        return undefined;
    }
    Challenge.require(pending, environment.clock.now());

    return pending;
}
