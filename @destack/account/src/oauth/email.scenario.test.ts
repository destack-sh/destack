import { TokenResponse } from "../authentication/index.ts";
import { eq } from "@destack/db";
import { expect, test } from "@destack/test";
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
                    assurance: { level: 1, authenticatedAt: fixture.clock.now() },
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
        { error: "invalid_grant", error_description: "code is invalid: expired" },
    ]);
});
