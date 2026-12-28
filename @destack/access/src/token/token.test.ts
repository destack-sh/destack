import { TEST_START, testSimulation } from "@destack/test/world";
import { expect, refusal, test } from "@destack/test";
import { Scope, type Subject } from "@destack/sync";
import { Jwk, Jwt, type JwtClaims } from "@destack/identity";
import {
    ACCESS_TOKEN_TYPE,
    INSTALLATION_KEY,
    MAX_TOKEN_BYTES,
    SPACE_KEY,
    TokenVerifier,
} from "./token.ts";
import { TokenIssuer } from "./issuer.ts";
import { universe } from "../index.ts";
import { type Authentication, Caller, Credential } from "../context/index.ts";
import { principal } from "../declare/index.ts";
import { PackageId } from "@destack/package";
import { schema } from "@destack/schema";
import { BearerProtocol } from "@destack/environment";

/** Verify signed identity and reject cross-package, cross-partition and stale authority. */
test("verify scoped tokens", async () => {
    await using simulation = testSimulation();
    const world = simulation.environment("test");
    const keys = await world.crypto.generateKeyPair({ name: "ECDSA", namedCurve: "P-256" }, true, [
        "sign",
        "verify",
    ]);
    const publicKey = {
        ...(await Jwk.export(keys.publicKey, world.crypto)),
        kid: "current",
        alg: "ES256",
    };
    const issuer = "https://account.example";
    const audience = PackageId.parse("package-019f7480-0000-7000-8000-000000000001");
    const spaceId = schema.identifier("space").parse("space-019f7480-0000-7000-8000-000000000002");
    const subject: Subject = principal.user.reference("universe", "user-example");
    const issuedAt = Math.floor(TEST_START / 1000);
    const claims = {
        iss: issuer,
        aud: PackageId.resource(audience),
        sub: subject.id,
        iat: issuedAt,
        exp: issuedAt + 60,
        jti: "token-example",
        client_id: "client-019f7480-0000-7000-8000-000000000009",
        partition: spaceId,
        caller: {
            credential: { kind: "session", id: "session-example" },
            subject,
            groups: [],
            contacts: [],
        },
    };
    const verifier = new TokenVerifier({
        issuers: async (name) =>
            name === issuer
                ? {
                      authority: { kind: "universe" },
                      keys: { keys: [publicKey] },
                  }
                : undefined,
        environment: world,
    });
    const signed = await Jwt.sign(
        claims,
        { alg: "ES256", kid: "current", typ: ACCESS_TOKEN_TYPE },
        keys.privateKey,
        world.crypto,
    );
    const request = new Request("https://notes.example", {
        headers: { authorization: `Bearer ${signed}` },
    });
    const authentication = await verifier.authenticate(request, {
        audience: audience,
        now: issuedAt * 1000,
        partition: spaceId,
    });
    expect(current(authentication, audience, issuedAt * 1000, spaceId).subject).toEqual(subject);
    expect(() => current(authentication, audience, issuedAt * 1000, "another-space")).toThrow(
        "authentication required: caller authentication has a different audience or scope",
    );

    // accept an administrator impersonating a user and reject other impersonations
    const administrator: Subject = principal.user.reference("universe", "user-administrator");
    const impersonate = async (impersonator: Subject) =>
        verifier.authenticate(
            new Request(request, {
                headers: {
                    authorization: `Bearer ${await Jwt.sign(
                        { ...claims, act: [impersonator] },
                        {
                            alg: "ES256",
                            kid: "current",
                            typ: ACCESS_TOKEN_TYPE,
                        },
                        keys.privateKey,
                        world.crypto,
                    )}`,
                },
            }),
            { audience: audience, now: issuedAt * 1000, partition: spaceId },
        );
    const impersonated = current(
        await impersonate(administrator),
        audience,
        issuedAt * 1000,
        spaceId,
    );
    expect([impersonated.subject, impersonated.actors]).toEqual([subject, [administrator]]);
    for (const impersonator of [
        subject,
        principal.installation.reference("universe", "installation-example"),
    ]) {
        expect(await refusal(impersonate(impersonator))).toEqual([
            "UNAUTHORIZED",
            "DELEGATION_UNAUTHENTICATED",
            "authentication required: token delegation does not verify",
        ]);
    }

    // reject changed claims signed by a trusted key
    const changedRefusals = [];
    for (const changed of [
        { iss: "https://other.example" },
        { aud: audience },
        {
            aud: PackageId.resource(
                PackageId.parse("package-019f7480-0000-7000-8000-000000000008"),
            ),
        },
        { sub: "another-user" },
        { exp: issuedAt },
        { iat: issuedAt + 10, exp: issuedAt + 60 },
        { exp: issuedAt + 601 },
        { client_id: "user-example-client" },
        { client_id: "machine-019f7480-0000-7000-8000-000000000009" },
        { jti: "" },
        { partition: "space-019f7480-0000-7000-8000-000000000003" },
        { space: "space-019f7480-0000-7000-8000-000000000002" },
    ]) {
        const token = await Jwt.sign(
            { ...claims, ...changed },
            { alg: "ES256", kid: "current", typ: ACCESS_TOKEN_TYPE },
            keys.privateKey,
            world.crypto,
        );
        changedRefusals.push(
            await refusal(
                verifier.authenticate(
                    new Request(request, { headers: { authorization: `Bearer ${token}` } }),
                    { audience: audience, now: issuedAt * 1000, partition: spaceId },
                ),
            ),
        );
    }
    // refuse the issuer, the audiences and the issue time by verifying the token, the rest by its claims
    const unverified = ["UNAUTHORIZED", "TOKEN_UNAUTHENTICATED", "invalid access token"];
    const unclaimed = [
        "UNAUTHORIZED",
        "TOKEN_UNAUTHENTICATED",
        "authentication required: access token claims do not verify",
    ];
    expect(changedRefusals).toEqual([
        unverified,
        unverified,
        unverified,
        unclaimed,
        unclaimed,
        unverified,
        unclaimed,
        unclaimed,
        unclaimed,
        unclaimed,
        unclaimed,
        unclaimed,
    ]);

    // accept the audience among several, bound to the user's client, and refuse an untyped token
    const typed = async (payload: JwtClaims, typ: string) =>
        verifier.authenticate(
            new Request(request, {
                headers: {
                    authorization: `Bearer ${await Jwt.sign(payload, { alg: "ES256", kid: "current", typ }, keys.privateKey, world.crypto)}`,
                },
            }),
            { audience: audience, now: issuedAt * 1000, partition: spaceId },
        );
    const several = await typed(
        { ...claims, aud: [PackageId.resource(audience), "urn:destack:package:other"] },
        ACCESS_TOKEN_TYPE,
    );
    expect(several.credential.client).toBe(claims.client_id);
    expect(await refusal(typed(claims, "JWT"))).toEqual([
        "UNAUTHORIZED",
        "TOKEN_UNAUTHENTICATED",
        "invalid access token",
    ]);

    // reject a token signed by an untrusted key
    const attacker = await world.crypto.generateKeyPair(
        { name: "ECDSA", namedCurve: "P-256" },
        true,
        ["sign", "verify"],
    );
    const forged = await Jwt.sign(
        claims,
        { alg: "ES256", kid: "current", typ: ACCESS_TOKEN_TYPE },
        attacker.privateKey,
        world.crypto,
    );
    expect(
        await refusal(
            verifier.authenticate(
                new Request(request, { headers: { authorization: `Bearer ${forged}` } }),
                { audience: audience, now: TEST_START, partition: spaceId },
            ),
        ),
    ).toEqual(["UNAUTHORIZED", "TOKEN_UNAUTHENTICATED", "invalid access token"]);
    expect(
        await refusal(
            verifier.authenticate(request, {
                audience: audience,
                now: (issuedAt + 60) * 1000,
                partition: spaceId,
            }),
        ),
    ).toEqual([
        "UNAUTHORIZED",
        "CREDENTIAL_UNAUTHENTICATED",
        "authentication required: caller authentication is not current",
    ]);

    // refuse another token past the clock tolerance as a lapse too, which a fresh one cures
    const late = await Jwt.sign(
        { ...claims, jti: "late" },
        { alg: "ES256", kid: "current", typ: ACCESS_TOKEN_TYPE },
        keys.privateKey,
        world.crypto,
    );
    const verification = { audience, now: (issuedAt + 600) * 1000, partition: spaceId };
    expect(await refusal(verifier.verify(late, verification))).toEqual([
        "UNAUTHORIZED",
        "CREDENTIAL_UNAUTHENTICATED",
        "authentication required: the caller's credential lapsed",
    ]);

    // sign and verify workload identity, delegates and their grants
    const actor: Subject = principal.installation.reference(spaceId, "software-example");
    const deploymentId = schema
        .identifier("deployment")
        .parse("deployment-019f7480-0000-7000-8000-000000000004");
    const grant = schema.identifier("grant").parse("grant-019f7480-0000-7000-8000-000000000005");
    const packageId = PackageId.parse("package-019f7480-0000-7000-8000-000000000001");
    const permissions = [
        { permission: { packageId, type: "note", name: "read" }, scope: subject.id },
        { permission: { packageId, type: "note", name: "edit" }, scope: subject.id },
        { permission: { packageId, type: "note", name: "share" }, mode: "approval" as const },
        { permission: "*" as const, scope: "space-1" },
    ];
    const delegated = {
        caller: {
            ...authentication.caller,
            actors: [actor],
            grants: [grant],
            permissions,
            contacts: [{ medium: "email" as const, address: "alice@example.com" }],
        },
        credential: {
            ...authentication.credential,
            runs: [{ subject: actor, id: deploymentId }],
            assurance: { level: 2, authenticatedAt: issuedAt * 1000 },
        },
    };
    const signing = {
        authority: { kind: "universe" as const },
        issuer,
        sign: async (payload: JwtClaims, header: { readonly typ: string }) =>
            Jwt.sign(
                payload,
                { alg: "ES256", kid: "current", ...header },
                keys.privateKey,
                world.crypto,
            ),
    };
    const authority = new TokenIssuer(signing);
    const issued = await authority.issue(delegated, issuedAt * 1000, world);
    const represented = await verifier.authenticate(
        new Request(request, {
            headers: { authorization: `Bearer ${issued.accessToken}` },
        }),
        { audience: audience, now: issuedAt * 1000, partition: spaceId },
    );
    const access = current(represented, audience, issuedAt * 1000, spaceId);
    expect({
        runs: represented.credential.runs,
        actors: access.actors,
        grants: access.grants,
        permissions: access.permissions,
        principal: Caller.principal(access),
        assurance: represented.credential.assurance,
        contacts: Caller.contacts(access),
    }).toEqual({
        runs: [{ subject: actor, id: deploymentId }],
        actors: [actor],
        grants: [grant],
        permissions,
        principal: actor,
        assurance: { level: 2, authenticatedAt: issuedAt * 1000 },
        contacts: [],
    });

    // record a deployment for each workload in a delegation chain
    const secondActor = { ...actor, id: "second-software" };
    const secondDeployment = schema
        .identifier("deployment")
        .parse("deployment-019f7480-0000-7000-8000-000000000005");
    const chain = {
        caller: { ...delegated.caller, actors: [actor, secondActor] },
        credential: {
            ...delegated.credential,
            runs: [
                { subject: actor, id: deploymentId },
                { subject: secondActor, id: secondDeployment },
            ],
        },
    };
    const chained = await authority.issue(chain, issuedAt * 1000, world);
    const chainedCaller = await verifier.authenticate(
        new Request(request, {
            headers: { authorization: `Bearer ${chained.accessToken}` },
        }),
        { audience: audience, now: issuedAt * 1000, partition: spaceId },
    );
    const chainedAccess = current(chainedCaller, audience, issuedAt * 1000, spaceId);
    expect([
        chainedCaller.credential.runs,
        chainedAccess.actors,
        Caller.sender(chainedAccess),
    ]).toEqual([chain.credential.runs, [actor, secondActor], secondActor]);
    expect(
        await refusal(
            authority.issue(
                {
                    ...chain,
                    credential: {
                        ...chain.credential,
                        runs: [
                            { subject: secondActor, id: secondDeployment },
                            { subject: secondActor, id: deploymentId },
                        ],
                    },
                },
                issuedAt * 1000,
                world,
            ),
        ),
    ).toEqual([
        "UNAUTHORIZED",
        "WORKLOAD_IDENTITY_UNAUTHENTICATED",
        "authentication required: workload token identity must bind each workload to one deployment or revision",
    ]);

    // reject malformed chains signed outside TokenIssuer, and a delegate acting without a grant unless a person impersonates
    const chainRefusals = [];
    for (const act of [
        [],
        [actor, actor],
        [subject, actor],
        [{ ...actor, type: "space" }],
        [secondActor],
    ]) {
        const token = await signing.sign(
            {
                ...claims,
                exp: issuedAt + 30,
                act,
                caller: {
                    ...claims.caller,
                    credential: {
                        ...claims.caller.credential,
                        runs: [{ subject: actor, id: deploymentId }],
                    },
                },
            },
            { typ: ACCESS_TOKEN_TYPE },
        );
        chainRefusals.push(
            await refusal(
                verifier.authenticate(
                    new Request(request, {
                        headers: { authorization: `Bearer ${token}` },
                    }),
                    { audience: audience, now: issuedAt * 1000, partition: spaceId },
                ),
            ),
        );
    }
    // refuse an empty chain by its claims, a repeated or self chain as a delegation, and an unexpected actor as identity
    const delegation = [
        "UNAUTHORIZED",
        "DELEGATION_UNAUTHENTICATED",
        "authentication required: token delegation does not verify",
    ];
    const identity = [
        "UNAUTHORIZED",
        "WORKLOAD_IDENTITY_UNAUTHENTICATED",
        "authentication required: missing run subject",
    ];
    expect(chainRefusals).toEqual([
        [
            "UNAUTHORIZED",
            "TOKEN_UNAUTHENTICATED",
            "authentication required: access token claims do not verify",
        ],
        delegation,
        delegation,
        identity,
        identity,
    ]);

    // reject space authorities delegating for global users
    const local = new TokenIssuer({ ...signing, authority: { kind: "space", space: spaceId } });
    expect(await refusal(local.issue(delegated, issuedAt * 1000, world))).toEqual([
        "UNAUTHORIZED",
        "TOKEN_OUTSIDE_AUTHORITY_UNAUTHENTICATED",
        "authentication required: token exceeds issuer authority",
    ]);
    const localVerifier = new TokenVerifier({
        issuers: async (name) =>
            name === issuer
                ? {
                      authority: { kind: "space", space: spaceId },
                      keys: { keys: [publicKey] },
                  }
                : undefined,
        environment: world,
    });
    expect(
        await refusal(
            localVerifier.authenticate(request, {
                audience: audience,
                now: issuedAt * 1000,
                partition: spaceId,
            }),
        ),
    ).toEqual([
        "UNAUTHORIZED",
        "TOKEN_OUTSIDE_AUTHORITY_UNAUTHENTICATED",
        "authentication required: token exceeds issuer authority",
    ]);

    // accept only the space's deployed software
    const workload = {
        caller: Caller.of(actor),
        credential: {
            ...authentication.credential,
            kind: "workload",
            id: "credential-example",
            runs: [{ subject: actor, id: deploymentId }],
        },
    };
    const workloadToken = await local.issue(workload, issuedAt * 1000, world);
    const received = await localVerifier.authenticate(
        new Request(request, {
            headers: { authorization: `Bearer ${workloadToken.accessToken}` },
        }),
        { audience: audience, now: issuedAt * 1000, partition: spaceId },
    );
    expect(received.caller.subject).toEqual(actor);
    expect(received.credential.runs).toEqual([{ subject: actor, id: deploymentId }]);
    const { runs: _runs, ...undeployed } = workload.credential;
    const withoutDeployments = { ...workload, credential: undeployed };
    expect(await refusal(local.issue(withoutDeployments, issuedAt * 1000, world))).toEqual([
        "UNAUTHORIZED",
        "WORKLOAD_IDENTITY_UNAUTHENTICATED",
        "authentication required: workload token identity must bind each workload to one deployment or revision",
    ]);

    // accept the installation its key authenticated without a deployment
    const keyed = {
        ...withoutDeployments,
        credential: {
            ...undeployed,
            kind: INSTALLATION_KEY,
            id: "installation-key-example",
        },
    };
    const keyedToken = await local.issue(keyed, issuedAt * 1000, world);
    const keyedCaller = await localVerifier.authenticate(
        new Request(request, { headers: { authorization: `Bearer ${keyedToken.accessToken}` } }),
        { audience: audience, now: issuedAt * 1000, partition: spaceId },
    );
    expect([keyedCaller.caller.subject, keyedCaller.credential.runs]).toEqual([actor, undefined]);
    expect(
        await refusal(
            local.issue(
                {
                    ...keyed,
                    credential: {
                        ...keyed.credential,
                        runs: [{ subject: actor, id: deploymentId }],
                    },
                },
                issuedAt * 1000,
                world,
            ),
        ),
    ).toEqual([
        "UNAUTHORIZED",
        "WORKLOAD_IDENTITY_UNAUTHENTICATED",
        "authentication required: missing run subject",
    ]);

    // accept the installation its space's key authenticated without a deployment, as its host forwards its writes
    const spaceKeyed = {
        ...withoutDeployments,
        credential: { ...undeployed, kind: SPACE_KEY, id: spaceId },
    };
    const spaceKeyedToken = await local.issue(spaceKeyed, issuedAt * 1000, world);
    const spaceKeyedCaller = await localVerifier.authenticate(
        new Request(request, {
            headers: { authorization: `Bearer ${spaceKeyedToken.accessToken}` },
        }),
        { audience: audience, now: issuedAt * 1000, partition: spaceId },
    );
    expect([spaceKeyedCaller.caller.subject, spaceKeyedCaller.credential.runs]).toEqual([
        actor,
        undefined,
    ]);
});

test("issue universe tokens", async () => {
    // sign as the universe's authority
    await using simulation = testSimulation();
    const world = simulation.environment("test");
    const keys = await world.crypto.generateKeyPair({ name: "ECDSA", namedCurve: "P-256" }, true, [
        "sign",
        "verify",
    ]);
    const publicKey = {
        ...(await Jwk.export(keys.publicKey, world.crypto)),
        kid: "current",
        alg: "ES256",
    };
    const issuer = "https://account.example";
    const audience = PackageId.parse("package-019f7480-0000-7000-8000-000000000001");
    const authority = new TokenIssuer({
        authority: { kind: "universe" },
        issuer,
        sign: async (payload: JwtClaims, header: { readonly typ: string }) =>
            Jwt.sign(
                payload,
                { alg: "ES256", kid: "current", ...header },
                keys.privateKey,
                world.crypto,
            ),
    });

    // issue a token to the universe calling a package as itself
    const now = TEST_START;
    const subject: Subject = universe.reference(Scope.universe.id, Scope.universe.id);
    const issued = await authority.issue(
        {
            caller: Caller.of(subject),
            credential: {
                kind: "universe-key",
                id: Scope.universe.id,
                audience,
                verifiedAt: now,
                expiresAt: now + 60_000,
            },
        },
        now,
        world,
    );

    // verify it as the universe with no separate client
    const verifier = new TokenVerifier({
        issuers: async (name) =>
            name === issuer
                ? {
                      authority: { kind: "universe" },
                      keys: { keys: [publicKey] },
                  }
                : undefined,
        environment: world,
    });
    const verified = await verifier.verify(issued.accessToken, { audience: audience, now: now });
    expect([verified.caller.subject, verified.credential.client]).toEqual([subject, undefined]);
});

test("fit a delegated token in a socket's header", async () => {
    // sign tokens with a test key the verifier trusts
    await using simulation = testSimulation();
    const world = simulation.environment("test");
    const keys = await world.crypto.generateKeyPair({ name: "ECDSA", namedCurve: "P-256" }, true, [
        "sign",
        "verify",
    ]);
    const publicKey = {
        ...(await Jwk.export(keys.publicKey, world.crypto)),
        kid: "current",
        alg: "ES256",
    };
    const issuer = "https://account.example";
    const authority = new TokenIssuer({
        authority: { kind: "universe" },
        issuer,
        sign: async (payload: JwtClaims, header: { readonly typ: string }) =>
            Jwt.sign(
                payload,
                { alg: "ES256", kid: "current", ...header },
                keys.privateKey,
                world.crypto,
            ),
    });
    const verifier = new TokenVerifier({
        issuers: async (name) =>
            name === issuer
                ? { authority: { kind: "universe" }, keys: { keys: [publicKey] } }
                : undefined,
        environment: world,
    });

    // let two installations act for a person, with 20 permissions in each of three packages
    const spaceId = schema.identifier("space").parse("space-019f7480-0000-7000-8000-000000000002");
    const person = principal.user.reference(
        "universe",
        "user-019f7480-0000-7000-8000-000000000003",
    );
    const actors = [
        "installation-019f7480-0000-7000-8000-000000000004",
        "installation-019f7480-0000-7000-8000-000000000005",
    ].map((id) => principal.installation.reference(spaceId, id));
    const audience = PackageId.parse("package-019f7480-0000-7000-8000-000000000001");
    const packages = [
        audience,
        PackageId.parse("package-019f7480-0000-7000-8000-000000000006"),
        PackageId.parse("package-019f7480-0000-7000-8000-000000000007"),
    ];
    const permissions = packages.flatMap((packageId) =>
        Array.from({ length: 20 }, (_, index) => ({
            permission: { packageId, type: `type-${index % 4}`, name: `verb-${index}` },
            scope: spaceId,
        })),
    );
    const now = TEST_START;
    const authentication: Authentication = {
        caller: {
            ...Caller.of(person),
            actors,
            grants: [
                schema.identifier("grant").parse("grant-019f7480-0000-7000-8000-000000000008"),
                schema.identifier("grant").parse("grant-019f7480-0000-7000-8000-000000000009"),
            ],
            permissions,
        },
        credential: {
            kind: "session",
            id: "session-019f7480-0000-7000-8000-00000000000a",
            audience,
            scope: spaceId,
            verifiedAt: now,
            expiresAt: now + 60_000,
            assurance: { level: 2, authenticatedAt: now },
            runs: actors.map((subject, index) => ({
                subject,
                id: schema
                    .identifier("deployment")
                    .parse(`deployment-019f7480-0000-7000-8000-00000000000${index + 1}`),
            })),
        },
    };

    // issue the token, write it as a socket's bearer, and read the permissions back
    const issued = await authority.issue(authentication, now, world);
    const header = BearerProtocol.write(issued.accessToken);
    const verified = await verifier.verify(issued.accessToken, {
        audience,
        now,
        partition: spaceId,
    });

    // refuse a grant of 200 permissions on one object each, too many for a token
    const objects = Array.from({ length: 200 }, (_, index) => ({
        permission: { packageId: audience, type: "note", name: "read" },
        scope: spaceId,
        objectId: `note-019f7480-0000-7000-8000-${index.toString().padStart(12, "0")}`,
    }));
    const oversized = {
        ...authentication,
        caller: { ...authentication.caller, permissions: objects },
    };

    // fit the token and its header, give back what the chain gives, and refuse the oversized grant
    expect([
        issued.accessToken.length <= MAX_TOKEN_BYTES,
        header.length,
        verified.caller.permissions,
        await refusal(authority.issue(oversized, now, world)),
    ]).toEqual([
        true,
        4628,
        permissions,
        [
            "BAD_REQUEST",
            "TOKEN_SIZE_INVALID",
            "token is invalid: 55798 bytes exceed 7680, grant fewer permissions",
        ],
    ]);
});

test("limit a person's token to permissions", async () => {
    // sign tokens with a test key the verifier trusts
    await using simulation = testSimulation();
    const world = simulation.environment("test");
    const keys = await world.crypto.generateKeyPair({ name: "ECDSA", namedCurve: "P-256" }, true, [
        "sign",
        "verify",
    ]);
    const publicKey = {
        ...(await Jwk.export(keys.publicKey, world.crypto)),
        kid: "current",
        alg: "ES256",
    };
    const issuer = "https://account.example";
    const sign = async (payload: JwtClaims, header: { readonly typ: string }) =>
        Jwt.sign(
            payload,
            { alg: "ES256", kid: "current", ...header },
            keys.privateKey,
            world.crypto,
        );
    const authority = new TokenIssuer({ authority: { kind: "universe" }, issuer, sign });
    const verifier = new TokenVerifier({
        issuers: async (name) =>
            name === issuer
                ? { authority: { kind: "universe" }, keys: { keys: [publicKey] } }
                : undefined,
        environment: world,
    });

    // let a person decide one approval in one space for a minute
    const now = TEST_START;
    const audience = PackageId.parse("package-019f7480-0000-7000-8000-000000000001");
    const other = PackageId.parse("package-019f7480-0000-7000-8000-000000000006");
    const spaceId = schema.identifier("space").parse("space-019f7480-0000-7000-8000-000000000002");
    const permissions = ["approve", "reject"].map((method) => ({
        permission: { packageId: audience, type: "approval", name: "decide" },
        scope: spaceId,
        objectId: "approval-019f7480-0000-7000-8000-000000000003",
        method,
        until: now + 60_000,
    }));
    const person = Caller.of(principal.user.reference("universe", "user-example"));
    const authentication: Authentication = {
        caller: { ...person, permissions },
        credential: {
            kind: "session",
            id: "session-example",
            client: "https://account.example",
            audience,
            scope: spaceId,
            verifiedAt: now,
            expiresAt: now + 60_000,
        },
    };
    const { accessToken } = await authority.issue(authentication, now, world);
    const verified = await verifier.verify(accessToken, { audience, now, partition: spaceId });

    // issue it with an empty list, and with an actor under no grant
    const emptying = new TokenIssuer({
        authority: { kind: "universe" },
        issuer,
        sign: async (payload, header) => sign({ ...payload, authorization_details: [] }, header),
    });
    const empty = await emptying.issue(authentication, now, world);
    const actor = principal.user.reference("universe", "user-support");
    const acting = {
        ...authentication,
        caller: {
            ...authentication.caller,
            actors: [actor],
        },
    };
    const impersonating = await authority.issue(acting, now, world);

    // read the limit back, and refuse the token elsewhere, empty, or with an actor under no grant
    expect({
        caller: verified.caller,
        elsewhere: await refusal(
            verifier.verify(accessToken, { audience: other, now, partition: spaceId }),
        ),
        empty: await refusal(
            verifier.verify(empty.accessToken, { audience, now, partition: spaceId }),
        ),
        acting: await refusal(
            verifier.verify(impersonating.accessToken, { audience, now, partition: spaceId }),
        ),
    }).toEqual({
        caller: { ...person, permissions },
        elsewhere: ["UNAUTHORIZED", "TOKEN_UNAUTHENTICATED", "invalid access token"],
        empty: [
            "UNAUTHORIZED",
            "TOKEN_UNAUTHENTICATED",
            "authentication required: access token claims do not verify",
        ],
        acting: [
            "UNAUTHORIZED",
            "TOKEN_UNAUTHENTICATED",
            "authentication required: access token claims do not verify",
        ],
    });
});

test("verify an access token addressed to an RFC 8707 resource URL", async () => {
    // sign a token whose aud claim is a space MCP resource URL
    await using simulation = testSimulation();
    const world = simulation.environment("test");
    const issuer = "https://auth.example";
    const audience = PackageId.parse("package-019f7480-0000-7000-8000-000000000001");
    const mcpResource = "https://home--alice.destack.space/mcp";
    const subject: Subject = principal.user.reference("universe", "user-alice");
    const keys = await world.crypto.generateKeyPair({ name: "ECDSA", namedCurve: "P-256" }, true, [
        "sign",
        "verify",
    ]);
    const publicKey = {
        ...(await Jwk.export(keys.publicKey, world.crypto)),
        kid: "current",
        alg: "ES256",
    };
    const issuedAt = Math.floor(TEST_START / 1000);
    const token = await Jwt.sign(
        {
            iss: issuer,
            sub: subject.id,
            aud: mcpResource,
            iat: issuedAt,
            exp: issuedAt + 60,
            jti: "token-mcp-resource",
            client_id: "https://client.example/oauth-client.json",
            caller: {
                credential: { kind: "session", id: "session-example" },
                subject,
                groups: [],
                contacts: [],
            },
        },
        { alg: "ES256", kid: "current", typ: ACCESS_TOKEN_TYPE },
        keys.privateKey,
        world.crypto,
    );
    const verifier = new TokenVerifier({
        issuers: async (name) =>
            name === issuer
                ? { authority: { kind: "universe" }, keys: { keys: [publicKey] } }
                : undefined,
        environment: world,
    });

    // accept the token when resource includes its URL and refuse when it does not
    const accepted = await verifier.verify(token, {
        audience,
        now: issuedAt * 1000,
        resource: [PackageId.resource(audience), mcpResource],
    });
    const refused = await refusal(verifier.verify(token, { audience, now: issuedAt * 1000 }));

    expect([accepted.caller.subject, refused]).toEqual([
        subject,
        ["UNAUTHORIZED", "TOKEN_UNAUTHENTICATED", "invalid access token"],
    ]);
});

test("verify a bound token in its partition alone", async () => {
    // sign one token bound to a space and one bound to none
    await using simulation = testSimulation();
    const world = simulation.environment("test");
    const keys = await world.crypto.generateKeyPair({ name: "ECDSA", namedCurve: "P-256" }, true, [
        "sign",
        "verify",
    ]);
    const publicKey = {
        ...(await Jwk.export(keys.publicKey, world.crypto)),
        kid: "current",
        alg: "ES256",
    };
    const issuer = "https://account.example";
    const trust = { authority: { kind: "universe" as const }, keys: { keys: [publicKey] } };
    const authority = new TokenIssuer({
        authority: { kind: "universe" },
        issuer,
        sign: async (payload: JwtClaims, header: { readonly typ: string }) =>
            Jwt.sign(
                payload,
                { alg: "ES256", kid: "current", ...header },
                keys.privateKey,
                world.crypto,
            ),
    });
    const now = TEST_START;
    const audience = PackageId.parse("package-019f7480-0000-7000-8000-000000000001");
    const [own, other] = ["2", "3"].map((digit) =>
        schema.identifier("space").parse(`space-019f7480-0000-7000-8000-00000000000${digit}`),
    );
    const issue = async (scope?: string) => {
        const credential = {
            kind: "session",
            id: "session-example",
            client: "https://account.example",
            audience,
            ...(scope === undefined ? {} : { scope }),
            verifiedAt: now,
            expiresAt: now + 60_000,
        };
        const caller = Caller.of(principal.user.reference("universe", "user-example"));

        return (await authority.issue({ caller, credential }, now, world)).accessToken;
    };
    const tokens = [await issue(own), await issue()];

    // verify each for the space, for another and for none, twice as the second reuses the first
    const verifier = new TokenVerifier({
        issuers: async (name) => (name === issuer ? trust : undefined),
        environment: world,
    });
    const outcomes = [];
    for (const token of [...tokens, ...tokens]) {
        for (const partition of [own, other, undefined]) {
            const bound = partition === undefined ? {} : { partition };
            const [code] = await refusal(verifier.verify(token, { audience, now, ...bound }));
            outcomes.push(code === "UNAUTHORIZED" ? "refused" : "verified");
        }
    }

    // expect the bound one in its space and the unbound one in none
    const once = ["verified", "refused", "refused", "refused", "refused", "verified"];
    expect(outcomes).toEqual([...once, ...once]);
});

/** Require an authentication current at a time in a scope, and answer its caller. */
function current(
    authentication: Authentication,
    audience: PackageId,
    now: number,
    scope: string,
): Caller {
    Credential.requireCurrent(authentication.credential, audience, now, scope);

    return authentication.caller;
}
