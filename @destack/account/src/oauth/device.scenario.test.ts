import { Contact } from "@destack/access";
import { TokenResponse } from "../authentication/index.ts";
import { eq } from "@destack/db";
import { expect, test } from "@destack/test";
import { Credential } from "../credential/credential.ts";
import { client } from "../object/client.ts";
import { session } from "../object/session.ts";
import { nth, Identifier, present, schema } from "@destack/schema";
import { deviceAuthorization } from "../object/device-authorization.ts";
import {
    ISSUER,
    ORIGIN,
    OPERATOR_EMAIL,
    TestAccount,
    TestBrowser,
    TestJwt,
} from "../test/index.ts";
import {
    ACCESS_SECONDS,
    ACCOUNT_RESOURCE,
    BrowserSession,
    DEVICE_CODE,
    IdToken,
    LOOPBACK,
    PACKAGE_SECONDS,
    REDIRECT,
    SECOND,
    answered,
    issued,
    provider,
} from "../test/oauth.ts";
import { ANY_STRING, DeviceGrant } from "../test/fixture.ts";
import { Pkce } from "@destack/access/token";
import accountPackage from "../package.ts";

test("sign in by device code", async () => {
    // register a confidential client in an account from a secret only its registrar knows
    await using fixture = await TestAccount.open();
    const { person: owner, browser: ownerBrowser } = await fixture.signInBrowser("ada@example.com");
    const { id: accountId } = await fixture.createAccount(owner);
    const secret = await Credential.create("client-secret", fixture.environment);
    const registered = await owner.client(accountPackage).application.create({
        scope: accountId,
        name: "Television",
        redirectUris: [REDIRECT],
        tokenEndpointAuthMethod: "client_secret_post",
        clientSecret: secret.digest,
        grantTypes: [DEVICE_CODE, "refresh_token"],
    });
    expect([Object.hasOwn(registered, "clientSecret"), registered.user.id]).toEqual([
        false,
        owner.id,
    ]);

    // refuse a device authorization asking scopes beyond the client's
    const beyond = await provider(fixture, "/oauth2/device_authorization", {
        client_id: registered.clientId,
        client_secret: secret.secret,
        scope: "openid admin",
    });
    expect(await answered(beyond)).toEqual([
        400,
        {
            error: "invalid_scope",
            error_description: "scope is invalid: the client may not ask for these scopes",
        },
    ]);

    // request a device code as the client for the user to approve in the browser
    const credentials = { client_id: registered.clientId, client_secret: secret.secret };
    const requested = await provider(fixture, "/oauth2/device_authorization", {
        ...credentials,
        scope: "openid profile offline_access",
    });
    const grant = DeviceGrant.parse(await requested.clone().json());
    const page = `/oauth2/requests/device?user_code=${grant.user_code}`;
    const reviewed = await ownerBrowser.fetch(page);
    const approved = await ownerBrowser.verify(grant.user_code, "approve");
    expect([
        await answered(requested),
        reviewed.status,
        approved.status,
        await fixture.database
            .select({
                clientId: deviceAuthorization.table.clientId,
                status: deviceAuthorization.table.status,
            })
            .from(deviceAuthorization.table),
    ]).toEqual([
        [
            200,
            {
                device_code: grant.device_code,
                user_code: grant.user_code,
                verification_uri: `${ORIGIN}/home/verification`,
                verification_uri_complete: `${ORIGIN}/home/verification?user_code=${grant.user_code}`,
                expires_in: 1800,
                interval: 5,
            },
        ],
        200,
        200,
        [{ clientId: registered.clientId, status: "approved" }],
    ]);

    // refuse the code without the client's secret, and issue the tokens with it
    const exchange = (fields: Record<string, string>) =>
        provider(fixture, "/oauth2/token", {
            grant_type: DEVICE_CODE,
            device_code: grant.device_code,
            ...fields,
        });
    const unauthenticated = await exchange({ ...credentials, client_secret: "dst_ocs_wrong" });
    const issuedTokens = await exchange(credentials);
    const tokens = TokenResponse.parse(await issuedTokens.clone().json());
    expect([await answered(unauthenticated), await answered(issuedTokens)]).toEqual([
        [
            401,
            {
                error: "invalid_client",
                error_description: "authentication required: the client_secret is invalid",
            },
        ],
        [200, issued("openid profile offline_access", ACCESS_SECONDS, { refresh: true, id: true })],
    ]);
    const idToken = await fixture.verifyIdToken(present(tokens.id_token, "the ID token"));
    expect(IdToken.parse(idToken)).toEqual({
        iss: ISSUER,
        sub: owner.id,
        aud: registered.clientId,
    });

    // refuse the platform's operator suspending themselves, which would leave none to resume them
    const operator = await fixture.elevate(await fixture.signIn(OPERATOR_EMAIL));
    await expect(
        operator.client(accountPackage).user.suspend({ id: operator.id }),
    ).rejects.toMatchObject({
        code: "BAD_REQUEST",
        message: `suspension of user '${operator.id}' is invalid: a caller cannot suspend itself`,
    });

    // refuse further tokens once the operator suspends the user
    await operator.client(accountPackage).user.suspend({
        id: owner.id,
    });
    const suspended = await provider(fixture, "/oauth2/token", {
        ...credentials,
        grant_type: "refresh_token",
        refresh_token: present(tokens.refresh_token, "the refresh token"),
    });
    expect(await answered(suspended)).toEqual([
        400,
        {
            error: "invalid_grant",
            error_description: "grant is invalid: sign-in revoked",
        },
    ]);
});

test("sign in a loopback client", async () => {
    // authorize a fresh client with a challenge on the loopback, signed out and signed in
    await using fixture = await TestAccount.open();
    const { person: owner, browser: ownerBrowser } = await fixture.signInBrowser("ada@example.com");
    const signedOut = fixture.browser();
    const clientId = Identifier.create("client", fixture.environment);
    const verifier = Pkce.verifier(fixture.environment.random);
    const query = new URLSearchParams({
        response_type: "code",
        client_id: clientId,
        redirect_uri: LOOPBACK,
        scope: "openid profile email offline_access",
        resource: ACCOUNT_RESOURCE,
        state: "state-1",
        code_challenge: await Pkce.challenge(verifier, fixture.environment.crypto),
        code_challenge_method: "S256",
    });
    const away = await signedOut.fetch(`/oauth2/authorize?${query}`);
    const asked = await ownerBrowser.fetch(`/oauth2/authorize?${query}`);
    const signIn = new URL(TestBrowser.location(away));
    const consentPage = new URL(TestBrowser.location(asked));
    expect({
        away: [away.status, `${signIn.origin}${signIn.pathname}`],
        asked: [asked.status, `${consentPage.origin}${consentPage.pathname}`],
    }).toEqual({
        away: [302, `${ORIGIN}/home/sign-in`],
        asked: [302, `${ORIGIN}/home/consent`],
    });

    // return a denial to the client, then a code once the person allows a new request
    const decide = async (page: URL, action: "approve" | "deny") => {
        return new URL(await ownerBrowser.consent(page.href, action));
    };
    const authorize = async () =>
        new URL(TestBrowser.location(await ownerBrowser.fetch(`/oauth2/authorize?${query}`)));
    const denied = await decide(consentPage, "deny");
    const approved = await decide(await authorize(), "approve");
    expect({
        denied: [`${denied.origin}${denied.pathname}`, Object.fromEntries(denied.searchParams)],
        approved: [
            `${approved.origin}${approved.pathname}`,
            Object.fromEntries(approved.searchParams),
        ],
    }).toEqual({
        denied: [
            LOOPBACK,
            {
                error: "access_denied",
                error_description: "the person denied access",
                state: "state-1",
                iss: ISSUER,
            },
        ],
        approved: [LOOPBACK, { code: ANY_STRING, state: "state-1", iss: ISSUER }],
    });

    // refuse and spend a code without its verifier, redeem a fresh one of the standing consent, and refuse it replayed
    const redeem = (code: string, codeVerifier = verifier) =>
        provider(fixture, "/oauth2/token", {
            grant_type: "authorization_code",
            code,
            redirect_uri: LOOPBACK,
            client_id: clientId,
            code_verifier: codeVerifier,
            resource: ACCOUNT_RESOURCE,
        });
    const code = present(approved.searchParams.get("code"), "the authorization code");
    const forged = await redeem(code, "f".repeat(43));
    const fresh = present((await authorize()).searchParams.get("code"), "the fresh code");
    const redeemed = await redeem(fresh);
    const replayed = await redeem(fresh);
    const tokens = TokenResponse.parse(await redeemed.clone().json());
    expect([await answered(forged), await answered(redeemed), await answered(replayed)]).toEqual([
        [
            400,
            {
                error: "invalid_grant",
                error_description: "code verifier is invalid: does not match its challenge",
            },
        ],
        [
            200,
            issued("openid profile email offline_access", PACKAGE_SECONDS, {
                refresh: true,
                id: true,
            }),
        ],
        [
            400,
            {
                error: "invalid_grant",
                error_description: "code is invalid: unknown or belongs to another client",
            },
        ],
    ]);

    // act as the person through the new client in the browser's session, registered as theirs at consent
    const signedIn = BrowserSession.parse(await (await ownerBrowser.fetch("/get-session")).json());
    const approving = await fixture.database
        .select({ id: session.table.id, authenticatedAt: session.table.authenticatedAt })
        .from(session.table)
        .where(eq(session.table.id, schema.identifier("session").parse(signedIn.session.id)));
    const { id: sessionId, authenticatedAt } = nth(approving, 0);
    const issuedAt = Math.floor(fixture.clock.now() / 1000);
    expect([
        TestJwt.claims(tokens.access_token),
        await fixture.database
            .select({ id: client.table.id, scope: client.table.scope })
            .from(client.table)
            .where(eq(client.table.id, clientId)),
    ]).toEqual([
        {
            iss: ISSUER,
            sub: owner.id,
            aud: [ACCOUNT_RESOURCE, `${ISSUER}/oauth2/userinfo`],
            client_id: clientId,
            sid: sessionId,
            scope: "openid profile email offline_access",
            jti: ANY_STRING,
            iat: issuedAt,
            exp: issuedAt + PACKAGE_SECONDS,
            caller: {
                subject: owner.subject,
                groups: [],
                contacts: [{ medium: "email", address: "ada@example.com" }],
                credential: {
                    kind: "session",
                    id: sessionId,
                    assurance: { level: 1, authenticatedAt },
                    watermarks: await fixture.watermarks(),
                },
            },
        },
        [{ id: clientId, scope: owner.id }],
    ]);

    // step up in the browser a second later, then authorize another fresh client in it
    await fixture.simulation.jump(fixture.clock.now() + 1000);
    await fixture.elevate(owner, ownerBrowser);
    const steppedClientId = Identifier.create("client", fixture.environment);
    const stepped = await fixture.authorize(ownerBrowser, {
        clientId: steppedClientId,
        redirectUri: LOOPBACK,
        scope: "openid offline_access",
        state: "state-2",
        resource: ACCOUNT_RESOURCE,
    });

    // refresh the tokens a minute later
    const steppedTokens = TokenResponse.parse(await stepped.json());
    await fixture.simulation.jump(fixture.clock.now() + 60 * SECOND);
    const refreshed = await provider(fixture, "/oauth2/token", {
        grant_type: "refresh_token",
        refresh_token: present(steppedTokens.refresh_token, "the refresh token"),
        client_id: steppedClientId,
    });
    const renewed = TokenResponse.parse(await refreshed.json());

    // carry the approving session's second factor and the person's verified email into the tokens and their renewal
    const { caller } = TestJwt.claims(steppedTokens.access_token);
    const renewedCaller = TestJwt.claims(renewed.access_token).caller;
    const stepping = await fixture.database
        .select({ authenticatedAt: session.table.authenticatedAt })
        .from(session.table)
        .where(eq(session.table.id, schema.identifier("session").parse(caller.credential.id)));
    const assurance = { level: 2, authenticatedAt: nth(stepping, 0).authenticatedAt };
    const contacts = [Contact.email("ada@example.com")];
    expect([
        [caller.credential.assurance, caller.contacts],
        [renewedCaller.credential.assurance, renewedCaller.contacts],
    ]).toEqual([
        [assurance, contacts],
        [assurance, contacts],
    ]);
});
