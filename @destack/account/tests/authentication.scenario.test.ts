import { TokenResponse } from "../src/authentication/index.ts";
import { Failure } from "@destack/error";
import { AuditCaller } from "@destack/object";
import { auditedCalls } from "@destack/object/test";
import { Subject, RequestId } from "@destack/sync";
import { Account, account, factor, passkey, session, userLogin } from "../src/object/index.ts";
import { user } from "../src/object/user.ts";
import { expect, single, test } from "@destack/test";
import { and, eq, isNull } from "@destack/db";
import { Identifier, type JsonObject, type JsonValue, present, schema } from "@destack/schema";
import { Ciphertext } from "@destack/identity";
import { ActiveSession } from "../src/better-auth/active-session.ts";
import { verification } from "../src/authentication/index.ts";
import {
    authenticatorCode,
    Enrollment,
    ISSUER,
    ORIGIN,
    PasskeyAuthenticator,
    SIGN_UP,
    TestAccount,
    TestBrowser,
    TestJwt,
} from "../src/test/index.ts";
import { DeviceGrant, Redirect } from "./fixture.ts";
import { principal } from "@destack/access";
import { PackageId } from "@destack/package";
import accountPackage from "../src/package.ts";

/** The port HTTPS origins listen on. */
const HTTPS_PORT = 443;

/** The email of the person each scenario signs in. */
const EMAIL = "florian@example.com";

/** The session Better Auth reports for a browser's cookie, without its times and tokens. */
const CurrentSession = schema.object({
    /** The session. */
    session: schema
        .object({
            /** The session's identifier. */
            id: schema.string(),
            /** The signed-in user. */
            userId: schema.string(),
        })
        .strip(),
    /** The signed-in user. */
    user: schema
        .object({
            /** The user's identifier. */
            id: schema.string(),
            /** The user's email address. */
            email: schema.string(),
            /** Whether the user proved the email address. */
            emailVerified: schema.boolean(),
        })
        .strip(),
});

/** The options a WebAuthn ceremony starts with. */
const CeremonyOptions = schema.looseObject({
    /** The challenge the authenticator signs. */
    challenge: schema.string(),
});

/** Order rows by their identifiers. */
function byId(left: { readonly id: string }, right: { readonly id: string }): number {
    return left.id.localeCompare(right.id);
}

/** Read a response as its status and JSON body. */
async function answered(response: Response): Promise<readonly [number, JsonValue]> {
    return [response.status, await response.json()];
}

/** Read the session a browser's cookie holds. */
async function current(browser: TestBrowser) {
    return CurrentSession.parse(await (await browser.fetch("/get-session")).json());
}

/** Verify a wrong authenticator code in a browser's sign-in. */
async function verifyWrongCode(browser: TestBrowser) {
    return answered(await browser.fetch("/two-factor/verify-totp", { code: "000000" }));
}

/** Sign a browser in by the person's mailed code, answering whether the second factor is due. */
async function signInByCode(fixture: TestAccount, browser: TestBrowser): Promise<unknown> {
    await browser.fetch("/email-otp/send-verification-otp", { email: EMAIL, type: "sign-in" });
    const signedIn = await browser.fetch("/sign-in/email-otp", {
        email: EMAIL,
        otp: await fixture.code(),
    });

    return await signedIn.json();
}

/** Enroll an authenticator in a browser a mailed code signs in, then sign the browser out. */
async function enroll(fixture: TestAccount, browser: TestBrowser) {
    // sign in with a mailed code
    const person = await fixture.signIn(EMAIL);
    await browser.fetch("/email-otp/send-verification-otp", { email: EMAIL, type: "sign-in" });
    await browser.fetch("/sign-in/email-otp", { email: EMAIL, otp: await fixture.code() });

    // enable an authenticator and verify the code it showed a step ago
    const enrollment = await browser.fetch("/two-factor/enable", { method: "totp" });
    const enrolled = Enrollment.parse(await enrollment.json());
    await browser.fetch("/two-factor/verify-totp", {
        code: await authenticatorCode(enrolled.totpURI, fixture.environment, -1),
    });
    await browser.fetch("/sign-out", {});

    return { ...enrolled, userId: person.id };
}

/** Serve the GitHub and Google endpoints Better Auth calls in callbacks, at the fixture's time. */
function answerProviders(fixture: TestAccount): void {
    // an ID token Google would sign for the configured client
    const now = Math.floor(fixture.clock.now() / 1000);
    const token = TestJwt.encode({
        iss: "https://accounts.google.com",
        aud: "google-client",
        sub: "google-subject",
        email: "ada@example.com",
        email_verified: true,
        name: "Ada",
        zoneinfo: "Europe/London",
        locale: "en-gb",
        iat: now,
        exp: now + 3600,
    });

    // an ID token a Microsoft tenant would sign, its email's domain verified by its owner
    const tenant = "9188040d-6c67-4c5b-b112-36a304b66dad";
    const microsoft = TestJwt.encode({
        iss: `https://login.microsoftonline.com/${tenant}/v2.0`,
        aud: "microsoft-client",
        tid: tenant,
        sub: "microsoft-subject",
        email: "grace@example.com",
        xms_edov: true,
        name: "Grace",
        iat: now,
        exp: now + 3600,
    });

    // answer each provider endpoint by URL
    const answers: JsonObject = {
        "https://github.com/login/oauth/access_token": {
            access_token: "github-access-token",
            token_type: "bearer",
            scope: "read:user,user:email",
        },
        "https://api.github.com/user": { id: 1, login: "octocat", name: null, email: null },
        "https://api.github.com/user/emails": [
            { email: "octo@example.com", primary: true, verified: true },
        ],
        "https://oauth2.googleapis.com/token": {
            access_token: "google-access-token",
            expires_in: 3600,
            id_token: token,
            token_type: "Bearer",
            scope: "openid email profile",
        },
        "https://login.microsoftonline.com/common/oauth2/v2.0/token": {
            access_token: "microsoft-access-token",
            expires_in: 3600,
            id_token: microsoft,
            token_type: "Bearer",
            scope: "openid email profile",
        },
    };

    // serve each provider's host on the network of the fixture's world
    const { simulation } = fixture;
    const hosts = new Set(Object.keys(answers).map((url) => new URL(url).hostname));
    for (const hostname of hosts) {
        simulation.network.server(hostname).http({
            hostname,
            port: HTTPS_PORT,
            fetch: (request) => {
                const url = new URL(request.url);

                return Response.json(answers[`${url.origin}${url.pathname}`]);
            },
        });
    }
}

test("sign a person up by a mailed code once, its mail linking the sign-up view, and end the browser's session from the command line and by signing out", async () => {
    await using fixture = await TestAccount.open();
    const { database, authenticator } = fixture;
    const started = (await auditedCalls(database)).length;

    // request a sign-in code through the HTTP route a browser calls
    const post = (path: string, body: object) =>
        fixture.fetch(
            new Request(`${ISSUER}${path}`, {
                method: "POST",
                headers: { "content-type": "application/json", origin: ORIGIN },
                body: JSON.stringify(body),
            }),
        );
    const requested = await post("/email-otp/send-verification-otp", {
        email: EMAIL,
        type: "sign-in",
    });
    const mailed = single(await fixture.links());
    const link = new URL(mailed.url);
    const otp = await fixture.code();

    // mail the code with a link entering it on the sign-up view, as nobody owns the email yet
    expect([
        await answered(requested),
        mailed.email,
        `${link.origin}${link.pathname}`,
        Object.fromEntries(link.searchParams),
    ]).toEqual([[200, { success: true }], EMAIL, `${ORIGIN}/sign-up`, { email: EMAIL, code: otp }]);

    // store the SHA-256 digest of the code in base64url beside its attempts alone
    const digest = await fixture.environment.crypto.digest(
        "SHA-256",
        new TextEncoder().encode(otp),
    );
    expect(single(await database.select().from(verification)).value).toBe(
        `${new Uint8Array(digest).toBase64({ alphabet: "base64url", omitPadding: true })}:0`,
    );

    // sign up with the code once, refusing its replay
    const signUp = {
        email: EMAIL,
        otp,
        ...SIGN_UP,
        name: "Florian",
        handle: "florian",
        regionId: "eu",
    };
    const verified = await post("/sign-in/email-otp", signUp);
    const cookies = verified.headers
        .getSetCookie()
        .map((cookie) => cookie.split(";")[0])
        .join("; ");
    const [status] = await answered(verified);
    const replay = await post("/sign-in/email-otp", signUp);
    expect([status, await answered(replay), await database.select().from(verification)]).toEqual([
        200,
        [
            400,
            {
                code: "BAD_REQUEST",
                reason: "INVALID_OTP",
                domain: "better-auth",
                message: "Invalid OTP",
            },
        ],
        [],
    ]);

    // store the person and their session, which the cookie signs in
    const person = single(
        await database
            .select({
                id: user.table.id,
                name: user.table.name,
                email: user.table.email,
                emailVerified: user.table.emailVerified,
            })
            .from(user.table)
            .where(eq(user.table.email, EMAIL)),
    );
    const login = single(
        await database
            .select({ id: session.table.id, userId: session.table.userId })
            .from(session.table)
            .where(eq(session.table.userId, person.id)),
    );
    const signedIn = present(
        await authenticator.auth.api.getSession({ headers: new Headers({ cookie: cookies }) }),
        "the cookie's session",
    );
    const active = await ActiveSession.read(login.id, database, fixture.clock.now());
    expect([person, login, signedIn.user.id, active.authenticationMethod]).toEqual([
        { id: person.id, name: "Florian", email: EMAIL, emailVerified: true },
        { id: login.id, userId: person.id },
        person.id,
        "email-otp",
    ]);

    // revoke the browser's session from the person's command line, without waiting for the cookie to expire
    const revoking = (await auditedCalls(database)).length;
    const commandLine = await fixture.signIn(EMAIL);
    await commandLine.client(accountPackage).session.revoke({
        userId: commandLine.id,
        id: login.id,
        requestId: RequestId.create(fixture.environment),
    });
    const revoked = await fixture.fetch(
        new Request(`${ISSUER}/get-session`, { headers: { cookie: cookies } }),
    );
    expect(await answered(revoked)).toEqual([
        401,
        {
            code: "UNAUTHORIZED",
            reason: "SESSION_UNAUTHENTICATED",
            domain: "@destack/account",
            message: "authentication required: the session is no longer authorized",
        },
    ]);

    // sign out through the browser protocol, keeping the session revoked and its cookie refused
    const signedOut = await fixture.fetch(
        new Request(`${ISSUER}/sign-out`, {
            method: "POST",
            headers: { cookie: cookies, origin: ORIGIN },
        }),
    );
    const after = await fixture.fetch(
        new Request(`${ISSUER}/get-session`, { headers: { cookie: cookies } }),
    );
    const [ended] = await database
        .select({ revokedAt: session.table.revokedAt })
        .from(session.table)
        .where(eq(session.table.id, login.id));
    expect([await answered(signedOut), await answered(after), ended?.revokedAt !== null]).toEqual([
        [200, { success: true }],
        [
            401,
            {
                code: "UNAUTHORIZED",
                reason: "SESSION_UNAUTHENTICATED",
                domain: "@destack/account",
                message: "authentication required: the session is no longer authorized",
            },
        ],
        true,
    ]);

    // retain each authentication request and its outcome without credential contents
    const audited = await auditedCalls(database);
    const calls = audited.slice(started);
    const browsing = audited.slice(started, revoking);
    expect(
        calls
            .filter((call) => call.method === "authentication.request")
            .map((call) => ({
                endpoint: call.execution.target.id,
                outcome: call.execution.outcome,
            })),
    ).toEqual([
        { endpoint: "/email-otp/send-verification-otp", outcome: { kind: "success" } },
        { endpoint: "/sign-in/email-otp", outcome: { kind: "success" } },
        {
            endpoint: "/sign-in/email-otp",
            outcome: {
                kind: "failure",
                error: Failure.http("BAD_REQUEST", "authentication rejected"),
            },
        },
        { endpoint: "/email-otp/send-verification-otp", outcome: { kind: "success" } },
        { endpoint: "/oauth2/token", outcome: { kind: "success" } },
        { endpoint: "/oauth2/token", outcome: { kind: "success" } },
        { endpoint: "/sign-out", outcome: { kind: "success" } },
    ]);

    // retain the person's personal account and session from the browser's sign-in, beside the system's sending of the mail
    const personal = single(
        await database
            .select({ id: account.table.id })
            .from(account.table)
            .where(eq(account.table.scope, person.id)),
    );
    const subject = principal.user.reference("universe", person.id);
    expect(
        browsing
            .filter(
                (call) =>
                    call.method !== "authentication.request" &&
                    Subject.same(AuditCaller.actor(call.execution.context.caller).subject, subject),
            )
            .map((call) => ({
                method: call.method,
                actor: AuditCaller.actor(call.execution.context.caller),
                target: call.execution.target,
                details: call.execution.details,
                outcome: call.execution.outcome,
            })),
    ).toEqual([
        {
            method: "account.create",
            actor: { subject },
            target: { type: "account", id: personal.id },
            details: {},
            outcome: { kind: "success" },
        },
        {
            method: "session.create",
            actor: { subject },
            target: { type: "session", id: login.id },
            details: { path: "/sign-in/email-otp" },
            outcome: { kind: "success" },
        },
    ]);
});

test("sign a person with an unproven email in with a mailed code, proving the email", async () => {
    // store a person whose email nobody proved yet
    await using fixture = await TestAccount.open();
    const browser = fixture.browser();
    const id = schema.identifier("user").parse("user-01996ab0-0000-7000-8000-0000000000e1");
    const email = "ada@example.com";
    await fixture.database.transaction(
        async (transaction) =>
            await transaction.insert(user.table).values({
                id,
                name: "Ada",
                email,
                ...SIGN_UP,
                homeId: Account.home(Account.personal(id)),
                createdAt: fixture.clock.now(),
                updatedAt: fixture.clock.now(),
            }),
    );

    // send a code and sign in with it
    const sent = await browser.fetch("/email-otp/send-verification-otp", {
        email,
        type: "sign-in",
    });
    const signedIn = await browser.fetch("/sign-in/email-otp", {
        email,
        otp: await fixture.code(),
    });

    // sign the person in with the email proven, spending the code
    expect({
        statuses: [sent.status, signedIn.status],
        person: await fixture.database
            .select({ id: user.table.id, emailVerified: user.table.emailVerified })
            .from(user.table)
            .where(eq(user.table.id, id)),
        session: (await current(browser)).user,
        challenges: await fixture.database.select().from(verification),
    }).toEqual({
        statuses: [200, 200],
        person: [{ id, emailVerified: true }],
        session: { id, email, emailVerified: true },
        challenges: [],
    });
});

test("send a sign-in by the code of an email nobody has to sign-up, creating nobody", async () => {
    // mail a code to a new email, and sign in with it as a sign-in, not a sign-up, carries it
    await using fixture = await TestAccount.open();
    const browser = fixture.browser();
    const email = "new@example.com";
    await browser.fetch("/email-otp/send-verification-otp", { email, type: "sign-in" });
    const otp = await fixture.code();
    const refused = await answered(await browser.fetch("/sign-in/email-otp", { email, otp }));

    // expect the sign-in refused toward sign-up, and nobody created with the email
    const created = await fixture.database
        .snapshot()
        .read(user.table)
        .findFirst({ where: { email } });
    expect({ refused, created }).toEqual({
        refused: [
            400,
            {
                code: "BAD_REQUEST",
                domain: "better-auth",
                reason: "SIGN_UP_REQUIRED",
                message: "nobody signed up with this email, so sign up first",
            },
        ],
        created: undefined,
    });
});

test("sign a person in with the latest of two mailed codes", async () => {
    // send a code, leave it unused and send another
    await using fixture = await TestAccount.open();
    const browser = fixture.browser();
    const person = await fixture.signIn("person@example.com");
    const send = () =>
        browser.fetch("/email-otp/send-verification-otp", {
            email: person.email,
            type: "sign-in",
        });
    const first = await answered(await send());
    await fixture.simulation.jump(fixture.clock.now() + 1);
    const sent = [first, await answered(await send())];

    // sign in with the second code
    await browser.fetch("/sign-in/email-otp", { email: person.email, otp: await fixture.code() });
    expect([sent, (await current(browser)).user]).toEqual([
        [
            [200, { success: true }],
            [200, { success: true }],
        ],
        { id: person.id, email: person.email, emailVerified: true },
    ]);
});

test("stop a passwordless sign-in at the second factor, and complete it with a recovery code once", async () => {
    // enroll an authenticator, storing its secret sealed and its recovery codes digested
    await using fixture = await TestAccount.open();
    const { backupCodes, userId } = await enroll(fixture, fixture.browser());
    const factorOf = async () =>
        single(
            await fixture.database
                .select()
                .from(factor.table)
                .where(eq(factor.table.userId, userId)),
        );
    const enrolled = await factorOf();

    // stop a mailed code at the second factor
    const browser = fixture.browser();
    const challenge = await signInByCode(fixture, browser);
    const unfinished: unknown = await (await browser.fetch("/get-session")).json();

    // complete the sign-in with a recovery code, spending it
    await browser.fetch("/two-factor/verify-backup-code", { code: backupCodes[0] });
    const consumed = await factorOf();
    expect({
        sealed: Ciphertext.safeParse(enrolled.secret).success,
        codes: [enrolled.recoveryCodes.length, consumed.recoveryCodes.length],
        challenge,
        unfinished,
        session: (await current(browser)).user.email,
    }).toEqual({
        sealed: true,
        codes: [10, 9],
        challenge: { twoFactorRedirect: true, twoFactorMethods: ["totp"] },
        unfinished: null,
        session: EMAIL,
    });
});

test("refuse a spent recovery code in a later sign-in", async () => {
    // spend a recovery code in one sign-in
    await using fixture = await TestAccount.open();
    const { backupCodes } = await enroll(fixture, fixture.browser());
    const first = fixture.browser();
    await signInByCode(fixture, first);
    const spent = await first.fetch("/two-factor/verify-backup-code", { code: backupCodes[0] });

    // refuse it in another
    const second = fixture.browser();
    await signInByCode(fixture, second);
    const replay = await second.fetch("/two-factor/verify-backup-code", { code: backupCodes[0] });
    expect([
        spent.status,
        await answered(replay),
        await (await second.fetch("/get-session")).json(),
    ]).toEqual([
        200,
        [
            401,
            {
                code: "UNAUTHORIZED",
                reason: "CODE_UNAUTHENTICATED",
                domain: "@destack/account",
                message: "authentication required: the recovery code is wrong or used",
            },
        ],
        null,
    ]);
});

test("lock a factor after five wrong codes across sign-ins, and accept its codes again fifteen minutes later", async () => {
    // try three wrong codes in one sign-in and two in another
    await using fixture = await TestAccount.open();
    const { totpURI } = await enroll(fixture, fixture.browser());
    const first = fixture.browser();
    await signInByCode(fixture, first);
    const tried = [
        await verifyWrongCode(first),
        await verifyWrongCode(first),
        await verifyWrongCode(first),
    ];
    const second = fixture.browser();
    await signInByCode(fixture, second);
    tried.push(await verifyWrongCode(second), await verifyWrongCode(second));

    // refuse the sixth code and then a right one while locked
    const locked = await verifyWrongCode(second);
    const right = async (browser: TestBrowser) =>
        answered(
            await browser.fetch("/two-factor/verify-totp", {
                code: await authenticatorCode(totpURI, fixture.environment, 0),
            }),
        );
    const refused = await right(second);

    // accept a right code in a new sign-in once the lock lifted
    await fixture.simulation.jump(fixture.clock.now() + 15 * 60_000);
    const third = fixture.browser();
    await signInByCode(fixture, third);
    const [status] = await right(third);
    const wrongCode = [
        401,
        {
            code: "UNAUTHORIZED",
            reason: "CODE_UNAUTHENTICATED",
            domain: "@destack/account",
            message: "authentication required: the code is wrong or expired",
        },
    ];
    const lockedOut = [
        429,
        {
            code: "TOO_MANY_REQUESTS",
            reason: "FACTOR_EXHAUSTED",
            domain: "@destack/account",
            message: "the wrong code count exceeds its limit: try again later",
        },
    ];
    expect({ tried, locked, refused, status }).toEqual({
        tried: Array.from({ length: 5 }, () => wrongCode),
        locked: lockedOut,
        refused: lockedOut,
        status: 200,
    });
});

test("accept one of two codes checked at once, refusing the other", async () => {
    // answer one sign-in's challenge with two right codes at once
    await using fixture = await TestAccount.open();
    const { totpURI, userId } = await enroll(fixture, fixture.browser());
    const sessionsOf = async () =>
        fixture.database
            .select({ id: session.table.id })
            .from(session.table)
            .where(and(eq(session.table.userId, userId), isNull(session.table.revokedAt)));
    const before = await sessionsOf();
    const browser = fixture.browser();
    await signInByCode(fixture, browser);
    const code = await authenticatorCode(totpURI, fixture.environment, 0);
    const answers = await Promise.all(
        [0, 1].map(async () => answered(await browser.fetch("/two-factor/verify-totp", { code }))),
    );

    // sign in through one alone, refusing the other however it interleaves
    const accepted = answers.filter(([status]) => status === 200).length;
    const created = (await sessionsOf()).length - before.length;
    expect([accepted, created]).toEqual([1, 1]);
});

test("refuse enrolling an authenticator over a verified one", async () => {
    // enroll, sign in through the factor, and enroll again
    await using fixture = await TestAccount.open();
    const { totpURI } = await enroll(fixture, fixture.browser());
    const browser = fixture.browser();
    await signInByCode(fixture, browser);
    await browser.fetch("/two-factor/verify-totp", {
        code: await authenticatorCode(totpURI, fixture.environment, 0),
    });
    expect(await answered(await browser.fetch("/two-factor/enable", { method: "totp" }))).toEqual([
        409,
        {
            code: "CONFLICT",
            reason: "FACTOR_EXISTS",
            domain: "@destack/account",
            message: "the person's authenticator already exists: disable it first",
        },
    ]);
});

test("disable an authenticator only with a current code", async () => {
    // sign in through the factor
    await using fixture = await TestAccount.open();
    const { totpURI, userId } = await enroll(fixture, fixture.browser());
    const browser = fixture.browser();
    await signInByCode(fixture, browser);
    const code = async (offset: number) => authenticatorCode(totpURI, fixture.environment, offset);
    await browser.fetch("/two-factor/verify-totp", { code: await code(0) });

    // refuse a wrong code, then disable with the next one
    await fixture.simulation.jump(fixture.clock.now() + 30_000);
    const wrong = await answered(await browser.fetch("/two-factor/disable", { code: "000000" }));
    const disabled = await browser.fetch("/two-factor/disable", { code: await code(0) });
    const left = await fixture.database
        .select({ id: factor.table.id })
        .from(factor.table)
        .where(eq(factor.table.userId, userId));
    expect([wrong, disabled.status, left]).toEqual([
        [
            401,
            {
                code: "UNAUTHORIZED",
                reason: "CODE_UNAUTHENTICATED",
                domain: "@destack/account",
                message: "authentication required: the code is wrong or expired",
            },
        ],
        200,
        [],
    ]);
});

test("approve a device's new client in a signed-in session, and redeem its code once as the client", async () => {
    // request a device code as a new client, and approve it in the person's signed-in browser
    await using fixture = await TestAccount.open();
    const { browser } = await fixture.signInBrowser(EMAIL);
    const device = fixture.browser();
    const clientId = Identifier.create("client", fixture.environment);
    const offered = await device.fetch(
        "/oauth2/device_authorization",
        new URLSearchParams({
            client_id: clientId,
            scope: "openid offline_access",
            resource: PackageId.resource(accountPackage.id),
        }),
    );
    const grant = DeviceGrant.parse(await offered.json());
    const approved = await browser.verify(grant.user_code, "approve");

    // redeem the code as the client once, its tokens naming the client
    const redeem = () =>
        device.fetch(
            "/oauth2/token",
            new URLSearchParams({
                grant_type: "urn:ietf:params:oauth:grant-type:device_code",
                client_id: clientId,
                device_code: grant.device_code,
            }),
        );
    const exchanged = await redeem();
    const tokens = TokenResponse.parse(await exchanged.json());
    expect({
        approved: approved.status,
        credential: TestJwt.claims(tokens.access_token).caller.credential.kind,
        reused: await answered(await redeem()),
    }).toEqual({
        approved: 200,
        credential: "client",
        reused: [
            400,
            {
                error: "invalid_grant",
                error_description:
                    "device code is invalid: it is unknown or belongs to another client",
            },
        ],
    });
});

test("refuse refreshing a device's tokens once the person revokes its client", async () => {
    // sign a device's new client in by a device code the person approves
    await using fixture = await TestAccount.open();
    const { person, browser } = await fixture.signInBrowser(EMAIL);
    const device = fixture.browser();
    const clientId = Identifier.create("client", fixture.environment);
    const offered = await device.fetch(
        "/oauth2/device_authorization",
        new URLSearchParams({
            client_id: clientId,
            scope: "openid offline_access",
            resource: PackageId.resource(accountPackage.id),
        }),
    );
    const grant = DeviceGrant.parse(await offered.json());
    await browser.verify(grant.user_code, "approve");
    const exchanged = await device.fetch(
        "/oauth2/token",
        new URLSearchParams({
            grant_type: "urn:ietf:params:oauth:grant-type:device_code",
            client_id: clientId,
            device_code: grant.device_code,
        }),
    );
    const tokens = TokenResponse.parse(await exchanged.json());

    // revoke the client, which no longer identifies
    await person.client(accountPackage).client.revoke({
        scope: person.id,
        id: clientId,
        requestId: RequestId.create(fixture.environment),
    });
    const refreshed = await device.fetch(
        "/oauth2/token",
        new URLSearchParams({
            grant_type: "refresh_token",
            client_id: clientId,
            refresh_token: present(tokens.refresh_token, "the refresh token"),
        }),
    );
    expect(await answered(refreshed)).toEqual([
        401,
        {
            error: "invalid_client",
            error_description: `authentication required: client '${clientId}' was revoked`,
        },
    ]);
});

test("list and revoke a session over the account package", async () => {
    // sign the owner in on two browsers, each beside a native client
    await using fixture = await TestAccount.open();
    const { person: owner, browser: ownerBrowser } = await fixture.signInBrowser(EMAIL);
    const { browser: otherBrowser } = await fixture.signInBrowser(EMAIL);
    const sessions = owner.client(accountPackage).session;

    // list the sessions of both browsers and both clients of the user
    const listed = await sessions.list({ userId: owner.id });
    const stored = await fixture.database
        .select({ id: session.table.id })
        .from(session.table)
        .where(eq(session.table.userId, owner.id));
    expect(
        listed.items
            .map(({ id, user: holder, revokedAt }) => ({ id, user: holder.id, revokedAt }))
            .toSorted(byId),
    ).toEqual(stored.map(({ id }) => ({ id, user: owner.id, revokedAt: null })).toSorted(byId));

    // revoke the other browser's session to sign it out
    const other = (await current(otherBrowser)).session.id;
    const before = present(
        listed.items.find((item) => item.id === other),
        "the other browser's session",
    );
    const revoked = await sessions.revoke({
        userId: owner.id,
        id: other,
        requestId: RequestId.create(fixture.environment),
    });
    expect([revoked, await answered(await otherBrowser.fetch("/get-session"))]).toEqual([
        {
            ...before,
            updatedBy: Subject.object(owner.subject),
            revokedAt: fixture.clock.now(),
            updatedAt: fixture.clock.now(),
            revision: before.revision + 1,
        },
        [
            401,
            {
                code: "UNAUTHORIZED",
                reason: "SESSION_UNAUTHENTICATED",
                domain: "@destack/account",
                message: "authentication required: the session is no longer authorized",
            },
        ],
    ]);

    // revoke every other session of the user except the calling one
    const { browser: thirdBrowser } = await fixture.signInBrowser(EMAIL);
    const calling = (await current(ownerBrowser)).session.id;
    await sessions.revokeOthers({
        userId: owner.id,
        id: calling,
        requestId: RequestId.create(fixture.environment),
    });
    expect([
        (await current(ownerBrowser)).session.id,
        await answered(await thirdBrowser.fetch("/get-session")),
    ]).toEqual([
        calling,
        [
            401,
            {
                code: "UNAUTHORIZED",
                reason: "SESSION_UNAUTHENTICATED",
                domain: "@destack/account",
                message: "authentication required: the session is no longer authorized",
            },
        ],
    ]);

    // close Better Auth's endpoints the session objects replace
    const closed = await Promise.all([
        ownerBrowser.fetch("/list-sessions"),
        ownerBrowser.fetch("/revoke-sessions", {}),
        ownerBrowser.fetch("/update-user", { name: "Renamed" }),
    ]);
    expect(closed.map((response) => response.status)).toEqual([404, 404, 404]);
});

test("register a passkey and sign in with it", async () => {
    // register the passkey through the browser ceremony
    await using fixture = await TestAccount.open();
    const { person: owner, browser: ownerBrowser } = await fixture.signInBrowser(EMAIL);
    const authenticator = await PasskeyAuthenticator.generate(ORIGIN, fixture.environment);
    const creation = await ownerBrowser.fetch("/passkey/generate-register-options");
    const registered = await ownerBrowser.fetch("/passkey/verify-registration", {
        response: await authenticator.register(CeremonyOptions.parse(await creation.json())),
        name: "laptop",
    });

    // sign in with the passkey in another browser
    const browser = fixture.browser();
    const request = await browser.fetch("/passkey/generate-authenticate-options");
    const signedIn = await browser.fetch("/passkey/verify-authentication", {
        response: await authenticator.authenticate(CeremonyOptions.parse(await request.json())),
    });
    const signed = await current(browser);
    const active = await ActiveSession.read(
        signed.session.id,
        fixture.database,
        fixture.clock.now(),
    );

    // store the passkey, and record it as the session's ceremony
    expect({
        statuses: [registered.status, signedIn.status],
        passkeys: await fixture.database
            .select({ name: passkey.table.name, userId: passkey.table.userId })
            .from(passkey.table),
        user: signed.user,
        method: active.authenticationMethod,
    }).toEqual({
        statuses: [200, 200],
        passkeys: [{ name: "laptop", userId: owner.id }],
        user: { id: owner.id, email: EMAIL, emailVerified: true },
        method: "webauthn",
    });
});

test("sign people up with github, google and microsoft, taking their name, time zone and locale from the profile or the sign-up", async () => {
    // complete each provider's authorization code callback in a separate browser
    await using fixture = await TestAccount.open({
        signIn: {
            providers: {
                github: { clientId: "github-client", clientSecret: "github-secret" },
                google: { clientId: "google-client", clientSecret: "google-secret" },
                microsoft: { clientId: "microsoft-client", clientSecret: "microsoft-secret" },
            },
        },
    });
    answerProviders(fixture);
    const signUp = async (provider: "github" | "google" | "microsoft") => {
        // follow the provider's page back to the callback with the sign-in's state
        const browser = fixture.browser();
        const started = await browser.fetch("/sign-in/social", {
            provider,
            callbackURL: "/",
            additionalData: { ...SIGN_UP, name: "Octo", handle: provider, regionId: "eu" },
        });
        const page = new URL(Redirect.parse(await started.json()).url);
        const state = present(page.searchParams.get("state"), "the state");
        await browser.fetch(
            `/callback/${provider}?code=${provider}-code&state=${encodeURIComponent(state)}`,
        );

        // read the person the callback signed up
        const signedUp = await current(browser);

        return fixture.database
            .select({
                name: user.table.name,
                timeZone: user.table.timeZone,
                locale: user.table.locale,
            })
            .from(user.table)
            .where(eq(user.table.id, schema.identifier("user").parse(signedUp.user.id)));
    };

    // list the providers, store each person's sign-up, and each provider identity without its signed ID token
    const listed: unknown = await (await fixture.browser().fetch("/sign-in/providers")).json();
    expect({
        listed,
        github: await signUp("github"),
        google: await signUp("google"),
        microsoft: await signUp("microsoft"),
        logins: await fixture.database
            .select({
                providerId: userLogin.table.providerId,
                providerUserId: userLogin.table.providerUserId,
                idToken: userLogin.table.idToken,
            })
            .from(userLogin.table),
    }).toEqual({
        listed: { providers: ["github", "google", "microsoft"] },
        github: [{ name: "Octo", ...SIGN_UP }],
        google: [{ name: "Ada", timeZone: "Europe/London", locale: "en-GB" }],
        microsoft: [{ name: "Grace", ...SIGN_UP }],
        logins: [
            { providerId: "github", providerUserId: "1", idToken: null },
            { providerId: "google", providerUserId: "google-subject", idToken: null },
            { providerId: "microsoft", providerUserId: "microsoft-subject", idToken: null },
        ],
    });
});
