import { TokenResponse } from "../authentication/index.ts";
import { expect, test, refusal, single } from "@destack/test";
import { Identifier, present, schema } from "@destack/schema";
import {
    ISSUER,
    TestAccount,
    TestBrowser,
    TestJwt,
    OWNER_EMAIL,
    STRANGER_EMAIL,
} from "../test/index.ts";
import { REDIRECT, SECOND, answered, codeOf, provider, registerNotes } from "../test/oauth.ts";
import {
    TokenVerifier,
    type AccessToken,
    TOKEN_LIFETIME_MILLISECONDS,
} from "@destack/access/token";
import { FOLLOWER_REVISION } from "@destack/sync/test";
import objectPackage from "@destack/object/package";
import { type GrantPermission, principal, Role } from "@destack/access";
import { PackageId } from "@destack/package";
import { Scope, Subject } from "@destack/sync";
import { ObjectSink } from "@destack/object/server";
import { account } from "../object/account.ts";
import { Identity } from "../object/identity.ts";
import { Credential } from "../credential/credential.ts";
import { ACCESS_TOKEN_TYPE, PERSONAL_ACCESS_TOKEN_TYPE } from "./index.ts";
import accountPackage from "../package.ts";
import { ANY_NUMBER, ANY_STRING, firstPage } from "../test/fixture.ts";

test("keep a token for reading to reads in each exchange", async () => {
    // authorize a client toward the MCP endpoint that only reads, and renew its token
    await using fixture = await TestAccount.open();
    const { person, browser } = await fixture.signInBrowser("ada@example.com", "ada");
    const clientId = Identifier.create("client", fixture.environment);
    const resource = `${new URL(ISSUER).origin}/mcp/readonly`;
    const authorized = await fixture.authorize(browser, {
        clientId,
        redirectUri: "http://127.0.0.1:53682/callback",
        scope: "offline_access",
        state: "state-1",
        resource,
    });
    const tokens = TokenResponse.parse(await authorized.json());
    const answer = await provider(fixture, "/oauth2/token", {
        grant_type: "refresh_token",
        refresh_token: present(tokens.refresh_token, "the refresh token"),
        client_id: clientId,
        resource,
    });
    const renewed = TokenResponse.parse(await answer.json());

    // read and rename the person with a token exchanged from each
    const attempt = async (token: string) => {
        const { accessToken } = await fixture.issuer.exchange(
            { token, type: ACCESS_TOKEN_TYPE },
            accountPackage.id,
            {},
        );
        const placed = await fixture.issuer.exchange(
            { token, type: ACCESS_TOKEN_TYPE },
            objectPackage.id,
            { partition: person.home },
        );
        const { access } = TestJwt.claims(placed.accessToken).caller.credential;
        const { user } = fixture.issuer.accounts(accessToken);
        const { name } = await user.get({ id: person.id });
        const renaming = await refusal(user.update({ id: person.id, name: "Renamed" }));

        return { isRead: name !== "Renamed", renaming: renaming[1], inHome: access };
    };
    const outcomes = [await attempt(tokens.access_token), await attempt(renewed.access_token)];

    // expect both to read alone
    const reading = { isRead: true, renaming: "WRITE_DENIED", inHome: "read" };
    expect(outcomes).toEqual([reading, reading]);
});

/** Renew a person's client with a refresh token and the successor it drew, if any. */
async function renew(
    fixture: TestAccount,
    clientId: string,
    token: string,
    successor?: Credential,
): Promise<readonly [number, string]> {
    const answer = await provider(fixture, "/oauth2/token", {
        grant_type: "refresh_token",
        refresh_token: token,
        client_id: clientId,
        ...(successor === undefined ? {} : { successor: successor.digest }),
    });
    const body = schema
        .looseObject({
            refresh_token: schema.string().exactOptional(),
            error_description: schema.string().exactOptional(),
        })
        .parse(await answer.json());
    const issued = body.refresh_token === undefined ? "no refresh token" : "a refresh token";

    return [answer.status, body.error_description ?? issued];
}

/** Sign a person in, answering their client, its refresh token and three successors it drew. */
async function openRenewal(fixture: TestAccount) {
    const { clientId, ...person } = await (await fixture.signIn(OWNER_EMAIL)).record();
    const first = present(person.tokens.refreshToken, "the refresh token");
    const draw = () => Credential.create("refresh-token", fixture.environment);

    return { clientId, first, second: await draw(), third: await draw(), fourth: await draw() };
}

test("repeat a renewal with the successor its client drew", async () => {
    // renew twice with one request, as a client whose first answer was lost
    await using fixture = await TestAccount.open();
    const { clientId, first, second, third, fourth } = await openRenewal(fixture);
    const renewed = await renew(fixture, clientId, first, second);
    const repeated = await renew(fixture, clientId, first, second);

    // renew with the successor, then receive the first request late
    const next = await renew(fixture, clientId, second.secret, third);
    const late = await renew(fixture, clientId, first, second);
    const after = await renew(fixture, clientId, third.secret, fourth);

    // expect the late request refused alone, the client going on
    const granted = [200, "no refresh token"];
    expect({ renewed, repeated, next, late, after }).toEqual({
        renewed: granted,
        repeated: granted,
        next: granted,
        late: [400, "refresh token is invalid: its successor was used since"],
        after: granted,
    });
});

test.for([{ successor: "no" }, { successor: "another" }] as const)(
    "end the sign-in of a used token returning with $successor successor",
    async ({ successor }) => {
        // renew a client, then use its first token again as a thief
        await using fixture = await TestAccount.open();
        const { clientId, first, second, third, fourth } = await openRenewal(fixture);
        const renewed = await renew(fixture, clientId, first, second);
        const stolen = await renew(
            fixture,
            clientId,
            first,
            successor === "no" ? undefined : fourth,
        );

        // expect the theft to end the client's own token too
        expect({
            renewed,
            stolen,
            own: await renew(fixture, clientId, second.secret, third),
        }).toEqual({
            renewed: [200, "no refresh token"],
            stolen: [400, "refresh token is invalid: was used before"],
            own: [400, "refresh token is invalid: unknown or belongs to another client"],
        });
    },
);

test("renew twice at once with one successor", async () => {
    // send one request twice at once, then renew with the successor
    await using fixture = await TestAccount.open();
    const { clientId, first, second, third } = await openRenewal(fixture);
    const both = await Promise.all([
        renew(fixture, clientId, first, second),
        renew(fixture, clientId, first, second),
    ]);
    const after = await renew(fixture, clientId, second.secret, third);
    const granted = [200, "no refresh token"];
    expect({ both, after }).toEqual({ both: [granted, granted], after: granted });
});

test("rotate and revoke tokens", async () => {
    // redeem a code of a registered client for its tokens
    await using fixture = await TestAccount.open();
    const { person: owner, browser } = await fixture.signInBrowser("ada@example.com");
    const registered = await registerNotes(owner);
    const query = new URLSearchParams({
        response_type: "code",
        client_id: registered.clientId,
        redirect_uri: REDIRECT,
        scope: "openid offline_access",
        code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
        code_challenge_method: "S256",
    });
    const consentPage = TestBrowser.location(await browser.fetch(`/oauth2/authorize?${query}`));
    const code = codeOf(await browser.consent(consentPage, "approve"));
    const redeemed = await provider(fixture, "/oauth2/token", {
        grant_type: "authorization_code",
        code,
        redirect_uri: REDIRECT,
        client_id: registered.clientId,
        code_verifier: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk",
    });
    const tokens = TokenResponse.parse(await redeemed.clone().json());

    // introspect both tokens as their client and as another
    const stranger = Identifier.create("client", fixture.environment);
    const introspect = async (token: string | undefined, clientId: string) => {
        const answer = await provider(fixture, "/oauth2/introspect", {
            token: present(token, "the token"),
            client_id: clientId,
        });

        return schema.looseObject({ active: schema.boolean() }).parse(await answer.json()).active;
    };
    const activity = [
        await introspect(tokens.access_token, registered.clientId),
        await introspect(tokens.refresh_token, registered.clientId),
        await introspect(tokens.access_token, stranger),
        await introspect(tokens.refresh_token, stranger),
    ];

    // refuse a fresh code once its minute passed and its expiry swept it
    const redeem = (lapsingCode: string) =>
        provider(fixture, "/oauth2/token", {
            grant_type: "authorization_code",
            code: lapsingCode,
            redirect_uri: REDIRECT,
            client_id: registered.clientId,
            code_verifier: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk",
        });
    const lapsing = codeOf(TestBrowser.location(await browser.fetch(`/oauth2/authorize?${query}`)));
    await fixture.simulation.jump(fixture.clock.now() + 61 * SECOND);
    const lapsed = await answered(await redeem(lapsing));

    // sign the person out, ending the session the access token rests on
    await browser.fetch("/sign-out", {});
    const ended = await introspect(tokens.access_token, registered.clientId);

    // refuse narrowing a refresh to a scope naming no resource
    const narrowed = await answered(
        await provider(fixture, "/oauth2/token", {
            grant_type: "refresh_token",
            refresh_token: present(tokens.refresh_token, "the refresh token"),
            client_id: registered.clientId,
            scope: "offline_access",
        }),
    );

    // renew offline, rotating the refresh token twice, then refuse the first one returning and every token of its family
    const refresh = async (token: string | undefined) =>
        provider(fixture, "/oauth2/token", {
            grant_type: "refresh_token",
            refresh_token: present(token, "the refresh token"),
            client_id: registered.clientId,
        });
    const renewing = await refresh(tokens.refresh_token);
    const second = TokenResponse.parse(await renewing.clone().json());
    const third = TokenResponse.parse(await (await refresh(second.refresh_token)).json());
    const reused = await answered(await refresh(tokens.refresh_token));
    const revoked = await answered(await refresh(third.refresh_token));

    // refuse a form giving a parameter twice
    const repeated = await fixture.fetch(
        new Request(`${ISSUER}/oauth2/token`, {
            method: "POST",
            headers: { "content-type": "application/x-www-form-urlencoded" },
            body: "grant_type=refresh_token&grant_type=authorization_code",
        }),
    );

    // refuse basic credentials that are no base64
    const malformed = await provider(
        fixture,
        "/oauth2/token",
        { grant_type: "refresh_token", refresh_token: present(tokens.refresh_token, "the token") },
        { authorization: "Basic %%%" },
    );

    expect({
        caching: redeemed.headers.get("cache-control"),
        activity,
        ended,
        narrowed,
        renewed: renewing.status,
        reused,
        revoked,
        repeated: await answered(repeated),
        malformed: await answered(malformed),
        lapsed,
    }).toEqual({
        caching: "no-store",
        activity: [true, true, false, false],
        ended: false,
        narrowed: [
            400,
            {
                error: "invalid_target",
                error_description: "resource is invalid: missing",
            },
        ],
        renewed: 200,
        reused: [
            400,
            {
                error: "invalid_grant",
                error_description: "refresh token is invalid: was used before",
            },
        ],
        revoked: [
            400,
            {
                error: "invalid_grant",
                error_description: "refresh token is invalid: unknown or belongs to another client",
            },
        ],
        repeated: [
            400,
            {
                error: "invalid_request",
                error_description: "request is invalid: a parameter is given more than once",
            },
        ],
        malformed: [
            401,
            {
                error: "invalid_client",
                error_description: "authentication required: the basic credentials are malformed",
            },
        ],
        lapsed: [
            400,
            {
                error: "invalid_grant",
                error_description: "code is invalid: unknown or belongs to another client",
            },
        ],
    });
});

/** A month and a day, past the thirty days a refresh token lasts. */
const REFRESH_EXPIRED_MILLISECONDS = 31 * 24 * 60 * 60_000;

/** A package another package declares with permissions for grants. */
const VAULT = PackageId.parse("package-01996ab0-0000-7000-8000-0000000000a1");

/** One day in milliseconds. */
const DAY = 24 * 60 * 60 * 1000;

/** Read the universe's position an access token is stamped with. */
function stampOf(claims: AccessToken): number {
    return single(present(claims.caller.credential.watermarks, "the watermarks")).sequence;
}

test("issue and revoke a token client", async () => {
    await using fixture = await TestAccount.open();
    let owner = await fixture.signIn(OWNER_EMAIL);
    const { accountId, spaceId } = await fixture.createSpace(owner);

    // ask for a token reading the account and one space's secrets
    const credential = await Credential.create("personal-access-token", fixture.environment);
    const permissions: GrantPermission[] = [
        { permission: account.permission("read"), scope: accountId },
        { permission: { packageId: VAULT, type: "version", name: "read" }, scope: spaceId },
    ];
    const expiresAt = fixture.store.clock.now() + DAY;
    const issuing = {
        scope: owner.id,
        name: "agent",
        digest: credential.digest,
        permissions,
        expiresAt,
    };

    // challenge a single factor
    expect(await refusal(owner.client(accountPackage).client.issue(issuing))).toEqual([
        "UNAUTHORIZED",
        "ASSURANCE_UNAUTHENTICATED",
        "authentication required: authentication assurance is too low",
    ]);
    owner = await fixture.elevate(owner);
    const issued = await owner.client(accountPackage).client.issue(issuing);
    expect(issued).toEqual({
        id: issued.id,
        createdAt: issued.createdAt,
        createdBy: Subject.object(owner.subject),
        updatedBy: Subject.object(owner.subject),
        managerInstallationId: null,
        managerPackageId: null,
        managerName: null,
        managerObject: null,
        detachedAt: null,
        detachedFields: [],
        updatedAt: issued.createdAt,
        revision: 1,
        labels: {},
        scope: owner.id,
        name: "agent",
        kind: "token",
        machine: null,
        platform: null,
        platformVersion: null,
        architecture: null,
        model: null,
        version: null,
        lastActiveAt: issued.createdAt,
        issuer: null,
        subject: null,
        revokedAt: null,
    });

    // grant the token the permissions until its expiry, from the owner in their scope
    const token = principal.client.reference(Scope.universe.id, issued.id);
    const grants = async () =>
        (await owner.client(objectPackage).grant.findMany({ scope: owner.id })).filter((grant) =>
            Subject.same(grant.delegate, token),
        );
    const [grant] = await grants();
    expect(await grants()).toEqual([
        {
            id: present(grant, "the token's grant").id,
            createdAt: issued.createdAt,
            revision: 1,
            scope: owner.id,
            delegator: Subject.object(owner.subject),
            delegate: Subject.object(token),
            delegateSpaceId: null,
            packageId: null,
            permissions,
            expiresAt,
            sessionId: null,
            delegation: "self",
        },
    ]);
    const grantId = present(grant, "the token's grant").id;

    // exchange the token for the owner's tokens through it, sending its grant by reference
    const exchange = (space?: Identifier<"space">) =>
        fixture.issuer.exchange(
            { token: credential.secret, type: PERSONAL_ACCESS_TOKEN_TYPE },
            space === undefined ? accountPackage.id : VAULT,
            space === undefined ? {} : { partition: space },
        );
    const issuedAt = Math.floor(fixture.clock.now() / 1000);
    const acting = (
        audience: string,
        position: { readonly log: string; readonly epoch: string },
    ) => ({
        iss: ISSUER,
        sub: owner.id,
        aud: audience,
        client_id: issued.id,
        scope: "",
        jti: ANY_STRING,
        iat: issuedAt,
        exp: issuedAt + TOKEN_LIFETIME_MILLISECONDS / 1000,
        act: [token],
        grants: [grantId],
        authorization_details: [
            {
                type: account.typeReference.packageId,
                actions: [["account", "read"]],
                locations: [accountId],
            },
            { type: VAULT, actions: [["version", "read"]], locations: [spaceId] },
        ],
        caller: {
            subject: owner.subject,
            groups: [],
            contacts: [],
            credential: {
                kind: "personal-access-token",
                id: issued.id,
                watermarks: [
                    {
                        scope: Scope.universe.id,
                        log: position.log,
                        epoch: position.epoch,
                        sequence: ANY_NUMBER,
                    },
                ],
            },
        },
    });

    // stamp each token with the universe's watermark at its exchange
    const { log } = fixture.database;
    const universalAt = await fixture.store.watermark(Scope.universe.id);
    const universal = TestJwt.claims((await exchange()).accessToken);
    const spacedAt = await fixture.store.watermark(Scope.universe.id);
    const spaced = TestJwt.claims((await exchange(spaceId)).accessToken);
    const exchangedAt = await log.position();
    expect([universal, spaced]).toEqual([
        acting(PackageId.resource(accountPackage.id), universalAt),
        { ...acting(PackageId.resource(VAULT), spacedAt), partition: spaceId },
    ]);
    const [universalStamp, spacedStamp] = [stampOf(universal), stampOf(spaced)];
    expect(universalStamp).toBeGreaterThanOrEqual(universalAt.sequence);
    expect(spacedStamp).toBeGreaterThanOrEqual(spacedAt.sequence);
    expect(spacedStamp).toBeLessThanOrEqual(exchangedAt.sequence);
    const bearer = fixture.issuer.accounts((await exchange()).accessToken);

    // find no owner's scope at all, which the grant leaves out
    expect(await refusal(bearer.client.findMany({ scope: owner.id }))).toEqual([
        "NOT_FOUND",
        "SCOPE_NOT_FOUND",
        `scope '${owner.id}' not found`,
    ]);

    // refuse unknown account permissions, unknown scopes and unbounded expiries
    const refusals = await Promise.all(
        [
            {
                permissions: [
                    {
                        permission: { ...account.permission("read"), name: "fly" },
                        scope: accountId,
                    },
                ],
            },
            {
                permissions: [
                    {
                        permission: { packageId: VAULT, type: "version", name: "read" },
                        scope: "elsewhere",
                    },
                ],
            },
            { expiresAt: fixture.store.clock.now() - 1 },
            { expiresAt: fixture.store.clock.now() + 400 * DAY },
        ].map((change) =>
            refusal(
                owner.client(accountPackage).client.issue({
                    ...issuing,
                    name: "refused",
                    ...change,
                }),
            ),
        ),
    );
    expect(refusals).toEqual([
        ["BAD_REQUEST", "PERMISSION_INVALID", "permission 'account.fly' is invalid: unknown"],
        [
            "BAD_REQUEST",
            "SCOPE_UNUSABLE_INVALID",
            "token scope 'elsewhere' is invalid: not usable by the token",
        ],
        [
            "BAD_REQUEST",
            "TOKEN_EXPIRY_INVALID",
            "token expiry is invalid: must be within 366 days from now",
        ],
        [
            "BAD_REQUEST",
            "TOKEN_EXPIRY_INVALID",
            "token expiry is invalid: must be within 366 days from now",
        ],
    ]);

    // hide the token from another user, who finds the owner's public profile alone
    const other = await fixture.signIn(STRANGER_EMAIL);
    expect(await other.client(accountPackage).client.findMany({ scope: owner.id })).toEqual([]);
    expect(
        await refusal(
            other.client(accountPackage).client.issue({
                ...issuing,
                scope: owner.id,
                name: "stolen",
                digest: (await Credential.create("personal-access-token", fixture.environment))
                    .digest,
                permissions: [],
            }),
        ),
    ).toEqual(["NOT_FOUND", "OBJECT_NOT_FOUND", "client not found"]);

    // revoke the token with its grant, refusing both at once
    const revoking = { scope: owner.id, id: issued.id };
    const revoked = await owner.client(accountPackage).client.revoke({
        ...revoking,
    });
    expect({
        revoked,
        grants: await grants(),
        exchanged: await refusal(exchange()),
        again: await refusal(
            owner.client(accountPackage).client.revoke({
                ...revoking,
            }),
        ),
    }).toEqual({
        revoked: {
            ...issued,
            revokedAt: fixture.clock.now(),
            updatedAt: fixture.clock.now(),
            revision: 2,
        },
        grants: [],
        exchanged: [
            "BAD_REQUEST",
            "REQUEST_INVALID",
            "the token endpoint refused the request: invalid_request: authentication required: the personal access token is invalid",
        ],
        again: ["PRECONDITION_FAILED", "CREDENTIAL_BLOCKED", "cannot use client: revoked"],
    });
});

test("lapse personal access tokens", async () => {
    await using fixture = await TestAccount.open();
    const { clock } = fixture;
    let owner = await fixture.signIn(OWNER_EMAIL);
    const { id: accountId } = await fixture.createAccount(owner);

    // issue a token reading the account for a day
    owner = await fixture.elevate(owner);
    const credential = await Credential.create("personal-access-token", fixture.environment);
    const expiresAt = fixture.store.clock.now() + DAY;
    await owner.client(accountPackage).client.issue({
        scope: owner.id,
        name: "agent",
        digest: credential.digest,
        permissions: [{ permission: account.permission("read"), scope: accountId }],
        expiresAt,
    });
    const exchange = async () =>
        TestJwt.claims(
            (
                await fixture.issuer.exchange(
                    { token: credential.secret, type: PERSONAL_ACCESS_TOKEN_TYPE },
                    accountPackage.id,
                    {},
                )
            ).accessToken,
        );
    expect((await exchange()).sub).toBe(owner.id);

    // end a token exchanged a minute before the grant lapses at the lapse
    await fixture.simulation.jump(clock.now() + DAY - 60_000);
    expect((await exchange()).exp).toBe(Math.floor(expiresAt / 1000));

    // refuse it once the grant lapsed
    await fixture.simulation.jump(clock.now() + 60_001);
    expect(await refusal(exchange())).toEqual([
        "BAD_REQUEST",
        "REQUEST_INVALID",
        "the token endpoint refused the request: invalid_request: authentication required: the personal access token is invalid",
    ]);
});

test("exchange installation tokens", async () => {
    await using fixture = await TestAccount.open();
    const owner = await fixture.signIn(OWNER_EMAIL);
    const { accountId, spaceId, machine } = await fixture.createSpace(owner);
    const elsewhere = await fixture.createSpace(owner);
    await fixture.startIdentity(spaceId, machine);

    // place a second space in the account, and make an installation of the first its editor
    const sibling = Identifier.create("space", fixture.environment);
    const siblingMachine = await fixture.enroll(accountId, owner);
    await owner.client(accountPackage).space.create({
        accountId,
        id: sibling,
        name: `space-${sibling.slice(-12)}`,
        title: `space-${sibling.slice(-12)}`,
        machine: siblingMachine.machineId,
    });
    const automation = principal.installation.reference(
        spaceId,
        Identifier.create("installation", fixture.environment),
    );
    await owner.client(objectPackage).relationship.create({
        object: account.reference(owner.id, accountId),
        role: Role.EDITOR,
        subject: automation,
    });

    // exchange its token for a token of the second space
    const exchange = async (space: Identifier<"space">, subject?: Subject) =>
        fixture.identityOf(automation).exchange(VAULT, {
            partition: space,
            ...(subject === undefined ? {} : { subject }),
        });
    const { credential, ...identity } = TestJwt.claims(await exchange(sibling)).caller;
    expect([identity, credential.kind]).toEqual([
        { subject: automation, groups: [], contacts: [] },
        "installation-key",
    ]);

    // refuse acting as a user or in another account's spaces
    expect([
        await refusal(exchange(spaceId, owner.subject)),
        await refusal(exchange(elsewhere.spaceId)),
    ]).toEqual([
        [
            "BAD_REQUEST",
            "CLIENT_INVALID",
            `the token endpoint refused the request: unauthorized_client: ${owner.id} has no grant to ${automation.id}`,
        ],
        [
            "BAD_REQUEST",
            "CLIENT_INVALID",
            "the token endpoint refused the request: unauthorized_client: installation is forbidden: belongs to another account",
        ],
    ]);
});

test("follow the chain by assertion", async () => {
    await using fixture = await TestAccount.open();
    const owner = await fixture.signIn(OWNER_EMAIL);
    const { accountId, spaceId, machine } = await fixture.createSpace(owner);
    await fixture.startIdentity(spaceId, machine);

    // follow the account's scope in the space's chain replica as the space, by its granted tokens
    const chain = fixture.store.source.chainPublication.subscription({
        name: ObjectSink.chainName(spaceId),
        scope: spaceId,
        target: spaceId,
        parameters: {
            scopes: [spaceId, accountId],
            local: [],
            replicated: [{ scope: accountId, types: [] }],
            via: [],
            between: [],
        },
    });
    const controller = new AbortController();
    const followed = fixture
        .as(spaceId)
        .connect(accountPackage)
        .store.stream({ ...chain, revision: FOLLOWER_REVISION }, { signal: controller.signal })
        .then((pages) => firstPage(pages));

    // answer its first page
    expect(await refusal(followed).finally(() => controller.abort())).toBe("done");
});

test("bind universe tokens to a space", async () => {
    // sign a person's token toward the account package in their home
    await using fixture = await TestAccount.open();
    const person = await fixture.signIn("person@example.com");
    const { spaceId } = await fixture.personalHome(person);
    const { accessToken: token } = await person.exchange(accountPackage.id, { partition: spaceId });

    // authenticate calls to the home and to another space over the universe's directory
    const snapshot = fixture.database.snapshot();
    const { environment } = fixture.store;
    const verifier = new TokenVerifier({
        issuers: (issuer) => Identity.trust(snapshot, issuer, ISSUER),
        environment,
    });
    const authenticate = (partition: Identifier<"space">, headers: Record<string, string>) =>
        Identity.authenticate(
            snapshot,
            new Request("https://machine.test/", { headers }),
            verifier,
            {
                audience: accountPackage.id,
                partition,
                now: fixture.store.clock.now(),
            },
        );
    const bearer = { authorization: `Bearer ${token}` };
    const home = present(await authenticate(spaceId, bearer), "the home's authentication");
    expect({
        anonymous: await authenticate(spaceId, {}),
        home: home.caller.subject,
        other: await refusal(authenticate(Identifier.create("space", fixture.environment), bearer)),
    }).toEqual({
        anonymous: undefined,
        home: person.subject,
        other: [
            "UNAUTHORIZED",
            "TOKEN_UNAUTHENTICATED",
            "authentication required: access token claims do not verify",
        ],
    });
});

test("refuse an expired refresh", async () => {
    // sign a person in, then let a month pass
    await using fixture = await TestAccount.open();
    const person = await fixture.signIn("monthly@example.test");
    await fixture.simulation.jump(fixture.clock.now() + REFRESH_EXPIRED_MILLISECONDS);

    // refuse refreshing their tokens
    expect(await refusal(person.tokens())).toEqual([
        "BAD_REQUEST",
        "GRANT_INVALID",
        "the token endpoint refused the request: invalid_grant: refresh token is invalid: unknown or belongs to another client",
    ]);
});

test("sign in again after a month", async () => {
    // sign a person in, then let a month pass and sign them in again with a new code
    await using fixture = await TestAccount.open();
    const first = await fixture.signIn("returning@example.test");
    await fixture.simulation.jump(fixture.clock.now() + REFRESH_EXPIRED_MILLISECONDS);
    const again = await fixture.signIn("returning@example.test");

    // take the new sign-in's tokens, and refuse refreshing the first one's
    const tokens = await again.tokens();
    expect([tokens.expiresAt > fixture.clock.now(), await refusal(first.tokens())]).toEqual([
        true,
        [
            "BAD_REQUEST",
            "GRANT_INVALID",
            "the token endpoint refused the request: invalid_grant: refresh token is invalid: unknown or belongs to another client",
        ],
    ]);
});

test("grant installation tokens", async () => {
    // make an installation of a space its account's editor
    await using fixture = await TestAccount.open();
    const owner = await fixture.signIn(OWNER_EMAIL);
    const { accountId, spaceId, machine } = await fixture.createSpace(owner);
    await fixture.startIdentity(spaceId, machine);
    const automation = principal.installation.reference(
        spaceId,
        Identifier.create("installation", fixture.environment),
    );
    await owner.client(objectPackage).relationship.create({
        object: account.reference(owner.id, accountId),
        role: Role.EDITOR,
        subject: automation,
    });

    // take its token of the object package toward the universe, and toward its own space
    const identity = fixture.identityOf(automation);
    const universe = TestJwt.claims(await identity.granted.token(objectPackage.id, {}));
    const exchanged = await identity.exchange(objectPackage.id, { partition: spaceId });
    const space = TestJwt.claims(exchanged);
    expect([universe.partition, space.partition]).toEqual([undefined, spaceId]);
});
