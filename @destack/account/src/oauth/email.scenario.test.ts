import { CODE_PATH, TokenResponse } from "../authentication/index.ts";
import { eq } from "@destack/db";
import { MailError } from "@destack/email/error";
import { expect, test } from "@destack/test";
import { worldTelemetry } from "@destack/object/test";
import { client } from "../object/client.ts";
import { session } from "../object/session.ts";
import { nth, Identifier } from "@destack/schema";
import { verification } from "../authentication/index.ts";
import { ISSUER, TestAccount, TestJwt } from "../test/index.ts";
import { ACCOUNT_RESOURCE, PACKAGE_SECONDS, answered, issued, provider } from "../test/oauth.ts";
import { ANY_STRING } from "../test/fixture.ts";
import { EMAIL_CODE } from "../oauth/index.ts";

test("sign in by mailed code", async () => {
    // mail a code, and exchange it for the person's tokens on a new client
    await using fixture = await TestAccount.open();
    const owner = await fixture.signIn("ada@example.com");
    const browser = fixture.browser();
    const clientId = Identifier.create("client", fixture.environment);
    const send = () =>
        browser.fetch("/email-otp/send-verification-otp", {
            email: "ada@example.com",
            type: "sign-in",
        });
    const redeem = (code: string) =>
        provider(fixture, "/oauth2/token", {
            grant_type: EMAIL_CODE,
            email: "ada@example.com",
            code,
            client_id: clientId,
            resource: ACCOUNT_RESOURCE,
        });
    await send();
    const otp = await fixture.code();
    const wrong = await redeem(otp === "000000" ? "111111" : "000000");
    const redeemed = await redeem(otp);
    const stored = await fixture.database
        .select({ identifier: verification.identifier })
        .from(verification)
        .where(eq(verification.identifier, "sign-in-otp-ada@example.com"));
    const spent = await redeem(otp);
    const tokens = TokenResponse.parse(await redeemed.clone().json());

    // issue tokens of the new client in a new session, registered as the person's
    const registered = await fixture.database
        .select({ id: client.table.id, scope: client.table.scope })
        .from(client.table)
        .where(eq(client.table.id, clientId));
    const signedIn = await fixture.database
        .select({ id: session.table.id })
        .from(session.table)
        .where(eq(session.table.clientId, clientId));
    const issuedAt = Math.floor(fixture.clock.now() / 1000);
    const wrongCode = [
        400,
        { error: "invalid_grant", error_description: "code is invalid: wrong or spent" },
    ];
    expect({
        wrong: await answered(wrong),
        redeemed: await answered(redeemed),
        claims: TestJwt.claims(tokens.access_token),
        registered,
        stored,
        spent: await answered(spent),
    }).toEqual({
        wrong: wrongCode,
        redeemed: [
            200,
            issued("openid profile offline_access", PACKAGE_SECONDS, { refresh: true, id: true }),
        ],
        claims: {
            iss: ISSUER,
            sub: owner.id,
            aud: [ACCOUNT_RESOURCE, `${ISSUER}/oauth2/userinfo`],
            client_id: clientId,
            sid: nth(signedIn, 0).id,
            scope: "openid profile offline_access",
            jti: ANY_STRING,
            iat: issuedAt,
            exp: issuedAt + PACKAGE_SECONDS,
            caller: {
                subject: owner.subject,
                groups: [],
                contacts: [{ medium: "email", address: "ada@example.com" }],
                credential: {
                    kind: "session",
                    id: nth(signedIn, 0).id,
                    assurance: { level: 2, authenticatedAt: fixture.clock.now() },
                    watermarks: await fixture.watermarks(),
                },
            },
        },
        registered: [{ id: clientId, scope: owner.id }],
        stored: [],
        spent: wrongCode,
    });

    // refuse a code past its expiry
    await send();
    await fixture.database
        .update(verification)
        .set({ expiresAt: fixture.clock.now() - 1 })
        .where(eq(verification.identifier, "sign-in-otp-ada@example.com"));
    expect(await answered(await redeem(await fixture.code()))).toEqual([
        400,
        { error: "expired_token", error_description: "code is invalid: expired" },
    ]);
});

/** The failure a sign-in answers when its code did not send. */
const unavailable = (email: string) => ({
    code: "SERVICE_UNAVAILABLE",
    domain: "@destack/account",
    reason: "MAIL_UNAVAILABLE",
    message: `sign-in mail to '${email}' is unavailable: its provider refused it`,
});

test("mail a sign-in code in the language of the browser", async () => {
    // ask for a code in a browser that prefers German, for an address nobody signed up with
    const locales: string[] = [];
    await using fixture = await TestAccount.open({
        signIn: {
            mail: {
                signIn: async ({ locale }) => {
                    locales.push(locale);
                },
            },
        },
    });
    const sent = await fixture.fetch(
        new Request(`${ISSUER}${CODE_PATH}`, {
            method: "POST",
            headers: {
                "accept-language": "de-CH,de;q=0.9,en;q=0.5",
                "content-type": "application/json",
                origin: new URL(ISSUER).origin,
            },
            body: JSON.stringify({ email: "nora@example.com", type: "sign-in" }),
        }),
    );
    await sent.body?.cancel();

    expect(locales).toEqual(["de-CH"]);
});

test("fail a sign-in whose email is invalid", async () => {
    // open a sign-in whose email its own package refuses
    const message = "email markup is invalid: '<a>' stays open";
    await using fixture = await TestAccount.open({
        signIn: {
            mail: {
                signIn: async () => {
                    throw MailError.of("MARKUP_INVALID", message);
                },
            },
        },
    });
    const sent = await fixture
        .browser()
        .fetch(CODE_PATH, { email: "nora@example.com", type: "sign-in" });
    await sent.body?.cancel();

    // answer an internal error, and record its cause
    expect([sent.status, worldTelemetry(fixture.environment).take()]).toEqual([
        500,
        [{ scope: "@destack/account", name: "FamilyError", message }],
    ]);
});

test("refuse a sign-in code that did not send", async () => {
    // open a sign-in whose mail provider refuses every message
    await using fixture = await TestAccount.open({
        signIn: {
            mail: {
                signIn: async () => {
                    throw MailError.of("PROVIDER_UNREACHABLE", "could not reach SES at 'ses.test'");
                },
            },
        },
    });
    const browser = fixture.browser();
    const send = async (email: string, type: string) =>
        await answered(await browser.fetch(CODE_PATH, { email, type }));

    // refuse alike for a known person and an unknown one
    expect([
        await send("member@example.com", "sign-in"),
        await send("nobody@example.com", "sign-in"),
    ]).toEqual([
        [503, unavailable("member@example.com")],
        [503, unavailable("nobody@example.com")],
    ]);

    // record the cause of each
    const cause = {
        scope: "@destack/account",
        name: "FamilyError",
        message: "could not reach SES at 'ses.test'",
    };
    expect(worldTelemetry(fixture.environment).take()).toEqual([cause, cause]);

    // refuse another kind of code alike, before it looks for the person
    const other = [
        400,
        {
            code: "BAD_REQUEST",
            domain: "http",
            message: "code type 'forget-password' is unknown",
            reason: "BAD_REQUEST",
        },
    ];
    expect([
        await send("member@example.com", "forget-password"),
        await send("nobody@example.com", "forget-password"),
    ]).toEqual([other, other]);
});
