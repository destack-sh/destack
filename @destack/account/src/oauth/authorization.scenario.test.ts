import { TokenResponse } from "../authentication/index.ts";
import { expect, test, refusal } from "@destack/test";
import { Identifier, present } from "@destack/schema";
import { TestBrowser } from "../test/index.ts";
import { DOMAINS } from "../test/index.ts";
import { ISSUER, UNIVERSE, UNIVERSE_ID, ORIGIN, TestAccount } from "../test/server.ts";
import {
    ACCESS_SECONDS,
    ACCOUNT_RESOURCE,
    DEVICE_CODE,
    Discovery,
    IdToken,
    LOOPBACK,
    REDIRECT,
    SECOND,
    answered,
    issued,
    provider,
    registerNotes,
} from "../test/oauth.ts";
import { ANY_STRING } from "../test/fixture.ts";
import { JWKS_PATH } from "../authentication/path.ts";
import { EMAIL_CODE, JWT_BEARER, TOKEN_EXCHANGE } from "../oauth/index.ts";
import { Pkce } from "@destack/access/token";
import accountPackage from "../package.ts";

test("authorize an application with PKCE", async () => {
    // let the person choose their time zone and locale, and register a public client
    await using fixture = await TestAccount.open();
    const { person: owner, browser } = await fixture.signInBrowser("ada@example.com", "ada");
    const current = await owner.client(accountPackage).user.get({ id: owner.id });
    await owner.client(accountPackage).user.update({
        id: owner.id,
        revision: current.revision,
        timeZone: "Europe/London",
        locale: "en-GB",
    });
    const registered = await registerNotes(owner);

    // discover the provider at its issuer, with the endpoints, grants and claims it adds
    const discovered = await provider(fixture, "/.well-known/openid-configuration");
    expect([discovered.status, Discovery.parse(await discovered.json())]).toEqual([
        200,
        {
            issuer: ISSUER,
            authorization_endpoint: `${ISSUER}/oauth2/authorize`,
            token_endpoint: `${ISSUER}/oauth2/token`,
            userinfo_endpoint: `${ISSUER}/oauth2/userinfo`,
            jwks_uri: `${ISSUER}${JWKS_PATH}`,
            device_authorization_endpoint: `${ISSUER}/oauth2/device_authorization`,
            grant_types_supported: [
                "authorization_code",
                "refresh_token",
                JWT_BEARER,
                TOKEN_EXCHANGE,
                EMAIL_CODE,
                DEVICE_CODE,
            ],
            code_challenge_methods_supported: ["S256"],
            claims_supported: [
                "iss",
                "sub",
                "aud",
                "exp",
                "iat",
                "auth_time",
                "nonce",
                "sid",
                "azp",
                "name",
                "picture",
                "email",
                "email_verified",
                "preferred_username",
                "locale",
                "zoneinfo",
            ],
            domains: DOMAINS,
            universe: UNIVERSE_ID,
        },
    ]);

    // address the universe by the domains and identifier its metadata publishes
    expect([await fixture.issuer.universe(), await fixture.issuer.universeId()]).toEqual([
        UNIVERSE,
        UNIVERSE_ID,
    ]);

    // authorize with a PKCE challenge, which sends the signed-in user to the consent page
    const verifier = Pkce.verifier(fixture.environment.random);
    const query = new URLSearchParams({
        response_type: "code",
        client_id: registered.clientId,
        redirect_uri: REDIRECT,
        scope: "openid profile email offline_access",
        state: "state-1",
        nonce: "nonce-1",
        code_challenge: await Pkce.challenge(verifier, fixture.environment.crypto),
        code_challenge_method: "S256",
    });
    const authorized = await browser.fetch(`/oauth2/authorize?${query}`);
    const consentPage = new URL(TestBrowser.location(authorized));
    expect([authorized.status, `${consentPage.origin}${consentPage.pathname}`]).toEqual([
        302,
        `${ORIGIN}/consent`,
    ]);

    // consent and return the user to the application with a code for its state from this issuer
    const callback = new URL(await browser.consent(consentPage.href, "approve"));
    expect([
        `${callback.origin}${callback.pathname}`,
        Object.fromEntries(callback.searchParams),
    ]).toEqual([REDIRECT, { code: ANY_STRING, state: "state-1", iss: ISSUER }]);

    // redeem the code with its verifier
    const redeem = (code: string, codeVerifier = verifier) =>
        provider(fixture, "/oauth2/token", {
            grant_type: "authorization_code",
            code,
            redirect_uri: REDIRECT,
            client_id: registered.clientId,
            code_verifier: codeVerifier,
        });
    const code = present(callback.searchParams.get("code"), "the authorization code");
    const redeemed = await redeem(code);
    const tokens = TokenResponse.parse(await redeemed.clone().json());
    expect(await answered(redeemed)).toEqual([
        200,
        issued("openid profile email offline_access", ACCESS_SECONDS, { refresh: true, id: true }),
    ]);

    // verify the ID token for this client and nonce with the published keys
    const idToken = await fixture.verifyIdToken(present(tokens.id_token, "the ID token"));
    expect(IdToken.parse(idToken)).toEqual({
        iss: ISSUER,
        sub: owner.id,
        aud: registered.clientId,
        nonce: "nonce-1",
    });

    // read the user's claims
    const userinfo = async (accessToken: string) =>
        answered(
            await provider(fixture, "/oauth2/userinfo", undefined, {
                authorization: `Bearer ${accessToken}`,
            }),
        );
    expect(await userinfo(tokens.access_token)).toEqual([
        200,
        {
            sub: owner.id,
            name: "ada@example.com",
            email: "ada@example.com",
            email_verified: true,
            preferred_username: "ada",
            locale: "en-GB",
            zoneinfo: "Europe/London",
        },
    ]);

    // refuse a replayed code and end the refresh tokens it issued, the access token lapsing at its expiry
    const refresh = (token: string) =>
        provider(fixture, "/oauth2/token", {
            grant_type: "refresh_token",
            refresh_token: token,
            client_id: registered.clientId,
        });
    const invalidGrant = [
        400,
        {
            error: "invalid_grant",
            error_description: "code is invalid: unknown or belongs to another client",
        },
    ];
    expect([
        await answered(await redeem(code)),
        await answered(await refresh(present(tokens.refresh_token, "the refresh token"))),
        (await userinfo(tokens.access_token))[0],
    ]).toEqual([
        invalidGrant,
        [
            400,
            {
                error: "invalid_grant",
                error_description: "refresh token is invalid: unknown or belongs to another client",
            },
        ],
        200,
    ]);

    // authorize again without consent and refuse a code without its verifier
    const authorize = async () =>
        new URL(TestBrowser.location(await browser.fetch(`/oauth2/authorize?${query}`)));
    const remembered = await authorize();
    const forged = await redeem(
        present(remembered.searchParams.get("code"), "the authorization code"),
        "forged".repeat(8),
    );
    expect([`${remembered.origin}${remembered.pathname}`, await answered(forged)]).toEqual([
        REDIRECT,
        [
            400,
            {
                error: "invalid_grant",
                error_description: "code verifier is invalid: does not match its challenge",
            },
        ],
    ]);

    // refresh the tokens of another authorization
    const another = present((await authorize()).searchParams.get("code"), "the authorization code");
    const fresh = TokenResponse.parse(await (await redeem(another)).json());
    const refreshed = await refresh(present(fresh.refresh_token, "the refresh token"));
    const renewed = TokenResponse.parse(await refreshed.clone().json());
    expect(await answered(refreshed)).toEqual([
        200,
        issued("openid profile email offline_access", ACCESS_SECONDS, { refresh: true, id: true }),
    ]);

    // list the consents to the application and to the person's own client, and revoke the application's a second later
    await fixture.simulation.jump(fixture.clock.now() + SECOND);
    const consents = await owner.client(accountPackage).oauthConsent.findMany({ scope: owner.id });
    expect(
        consents
            .map(({ clientId, scopes }) => ({ clientId, scopes }))
            .toSorted((left, right) => left.clientId.localeCompare(right.clientId)),
    ).toEqual(
        [
            {
                clientId: registered.clientId,
                scopes: ["openid", "profile", "email", "offline_access"],
            },
            { clientId: owner.clientId, scopes: ["openid", "profile", "offline_access"] },
        ].toSorted((left, right) => left.clientId.localeCompare(right.clientId)),
    );
    const revoked = present(
        consents.find(({ clientId }) => clientId === registered.clientId),
        "the application's consent",
    );
    await owner.client(accountPackage).oauthConsent.revoke({
        userId: owner.id,
        id: revoked.id,
        revision: revoked.revision,
    });
    const ended = await refresh(present(renewed.refresh_token, "the renewed refresh token"));
    expect([await answered(ended), (await userinfo(renewed.access_token))[0]]).toEqual([
        [
            400,
            {
                error: "invalid_grant",
                error_description: "refresh token is invalid: unknown or belongs to another client",
            },
        ],
        200,
    ]);

    // grant the consent again a second later, refusing the token from before and refreshing the new one
    await fixture.simulation.jump(fixture.clock.now() + SECOND);
    const regranted = TokenResponse.parse(
        await (
            await fixture.authorize(browser, {
                clientId: registered.clientId,
                redirectUri: REDIRECT,
                scope: "openid profile email offline_access",
                state: "state-2",
                resource: null,
            })
        ).json(),
    );
    expect([
        await answered(await refresh(present(renewed.refresh_token, "the renewed refresh token"))),
        await answered(
            await refresh(present(regranted.refresh_token, "the regranted refresh token")),
        ),
    ]).toEqual([
        [
            400,
            {
                error: "invalid_grant",
                error_description: "refresh token is invalid: unknown or belongs to another client",
            },
        ],
        [
            200,
            issued("openid profile email offline_access", ACCESS_SECONDS, {
                refresh: true,
                id: true,
            }),
        ],
    ]);

    // rename and disable the application
    const application = await owner
        .client(accountPackage)
        .application.get({ scope: owner.id, id: registered.id });
    const updated = await owner.client(accountPackage).application.update({
        scope: owner.id,
        id: registered.id,
        revision: application.revision,
        name: "Notebook",
        isDisabled: true,
    });
    expect([updated.name, updated.isDisabled, updated.revision]).toEqual([
        "Notebook",
        true,
        application.revision + 1,
    ]);

    // refuse authorizing the disabled client on a page, as its redirect is not to be trusted
    const disabled = new URLSearchParams({
        response_type: "code",
        client_id: registered.clientId,
        redirect_uri: REDIRECT,
        scope: "openid",
        state: "state-3",
        code_challenge: await Pkce.challenge(
            Pkce.verifier(fixture.environment.random),
            fixture.environment.crypto,
        ),
        code_challenge_method: "S256",
    });
    const refused = await browser.fetch(`/oauth2/authorize?${disabled}`);
    expect([refused.status, refused.headers.get("location")]).toEqual([
        302,
        `${ORIGIN}/sign-in?error=unauthorized_client&error_description=client+is+invalid%3A+disabled`,
    ]);

    // delete the application
    const deleted = await owner.client(accountPackage).application.delete({
        scope: owner.id,
        id: registered.id,
        revision: updated.revision,
    });
    expect(deleted).toEqual({});
    expect(
        await refusal(
            owner.client(accountPackage).application.get({ scope: owner.id, id: registered.id }),
        ),
    ).toEqual(["NOT_FOUND", "NOT_FOUND", `application '${registered.id}' not found`]);
});

test("refuse a resource for an application", async () => {
    // ask for a package's token as a registered application
    await using fixture = await TestAccount.open();
    const { person: owner, browser } = await fixture.signInBrowser("ada@example.com");
    const registered = await registerNotes(owner);
    const query = new URLSearchParams({
        response_type: "code",
        client_id: registered.clientId,
        redirect_uri: REDIRECT,
        scope: "openid",
        resource: ACCOUNT_RESOURCE,
        code_challenge: await Pkce.challenge(
            Pkce.verifier(fixture.environment.random),
            fixture.environment.crypto,
        ),
        code_challenge_method: "S256",
    });
    const refused = new URL(
        TestBrowser.location(await browser.fetch(`/oauth2/authorize?${query}`)),
    );

    // return the refusal to the application
    expect([
        `${refused.origin}${refused.pathname}`,
        Object.fromEntries(refused.searchParams),
    ]).toEqual([
        REDIRECT,
        {
            error: "invalid_target",
            error_description: `resource '${ACCOUNT_RESOURCE}' is invalid: applications only sign people in`,
            iss: ISSUER,
        },
    ]);
});

test("require a recent sign-in", async () => {
    // authorize a fresh client asking the person to sign in again, a second after they signed in
    await using fixture = await TestAccount.open();
    const { browser } = await fixture.signInBrowser("ada@example.com");
    await fixture.simulation.jump(fixture.clock.now() + 1000);
    const again = new URLSearchParams({
        response_type: "code",
        client_id: Identifier.create("client", fixture.environment),
        redirect_uri: LOOPBACK,
        scope: "openid offline_access",
        resource: ACCOUNT_RESOURCE,
        state: "state-2",
        code_challenge: await Pkce.challenge(
            Pkce.verifier(fixture.environment.random),
            fixture.environment.crypto,
        ),
        code_challenge_method: "S256",
        prompt: "login",
        max_age: "60",
    });
    const repeated = await browser.fetch(`/oauth2/authorize?${again}`);

    // send the browser to the sign-in page
    const signIn = new URL(TestBrowser.location(repeated));
    expect([repeated.status, `${signIn.origin}${signIn.pathname}`]).toEqual([
        302,
        `${ORIGIN}/sign-in`,
    ]);

    // authorize another asking for a sign-in no older than zero seconds
    const clientId = Identifier.create("client", fixture.environment);
    const query = new URLSearchParams({
        response_type: "code",
        client_id: clientId,
        redirect_uri: LOOPBACK,
        scope: "openid",
        resource: ACCOUNT_RESOURCE,
        state: "state-3",
        code_challenge: await Pkce.challenge(
            Pkce.verifier(fixture.environment.random),
            fixture.environment.crypto,
        ),
        code_challenge_method: "S256",
        max_age: "0",
    });
    const asked = new URL(TestBrowser.location(await browser.fetch(`/oauth2/authorize?${query}`)));

    // sign in again by a mailed code, then continue the stored request
    await browser.signIn("ada@example.com", () => fixture.code());
    await fixture.simulation.jump(fixture.clock.now() + 1000);
    const continued = await browser.fetch(`/oauth2/authorize?${asked.searchParams}`);
    const next = new URL(TestBrowser.location(continued));

    // send the browser to sign in first, then on to consent
    expect([`${asked.origin}${asked.pathname}`, `${next.origin}${next.pathname}`]).toEqual([
        `${ORIGIN}/sign-in`,
        `${ORIGIN}/consent`,
    ]);
});
