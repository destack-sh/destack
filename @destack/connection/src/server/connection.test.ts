import type { CallInput } from "@destack/object";
import { auditedCalls } from "@destack/object/test";
import { eq } from "@destack/db";
import { canonicalize, nth, present, schema } from "@destack/schema";
import { type Call, RequestId, type ObjectReference, Subject } from "@destack/sync";
import { expect, onTestFinished, refusal, test } from "@destack/test";
import {
    AuthorizationRequest,
    authorizationRequest,
    Connection,
    connection,
    integration,
} from "../object/index.ts";
import { OWNER, TestConnection, RESOURCE, TEST_CONNECTION, testIssuer } from "../test/index.ts";
import type { Material } from "../credential/credential.ts";
import type { ConnectionSpec } from "../declare/connection.ts";
import type { ConnectionProtocol } from "../declare/protocol.ts";
import { principal } from "@destack/access";

/** The redirect URI the test integration registered. */
const REDIRECT = "https://app.test/callback";

/** A second person who owns the scope. */
const BEA = schema.identifier("user").parse("user-01a1134b-0000-7000-8000-0000000000be");

/** Serve connections for one test. */
async function open(): Promise<TestConnection> {
    const fixture = await TestConnection.open();
    onTestFinished(() => fixture.close());

    return fixture;
}

/** A test connection: how it authenticates, the scopes and resource it needs, and its material. */
type Created = Pick<CallInput<typeof connection, "create">, "integration" | "id"> & {
    /** How it authenticates. */
    readonly protocol: ConnectionProtocol;
    /** The material a rotation supplies once it is created, none for authorized kinds. */
    readonly material?: Material;
    /** The scopes it requests, none by default. */
    readonly scopes?: readonly string[];
    /** The API it is for, the test server's by default. */
    readonly resource?: string;
};

/** Create a connection as the owner under the tests' declaration, rotating in its material. */
async function create(fixture: TestConnection, input: Created): Promise<ObjectReference> {
    // name it by its identifier, unique in its scope
    const { scopes = [], resource = RESOURCE, protocol, material, ...rest } = input;
    const id = rest.id ?? connection.generateId(fixture.environment);
    const created = await fixture.objects
        .mutate(fixture.context().access(), {
            id: RequestId.create(fixture.environment),
            calls: [
                connection.call("create", {
                    scope: fixture.scope.id,
                    ...TEST_CONNECTION.provision(),
                    ...rest,
                    id,
                    name: id,
                    spec: { resource, scopes: [...scopes], protocol },
                }),
            ],
        })
        .then(([written]) => written);

    // supply its material
    if (material !== undefined) {
        await fixture.objects.mutate(fixture.context().access(), {
            id: RequestId.create(fixture.environment),
            calls: [
                connection.call("rotate", { scope: fixture.scope.id, id: created.id, material }),
            ],
        });
    }

    return connection.reference(fixture.scope.id, created.id);
}

/** A connection's identifier, which seeds its refreshes' jitter. */
const FAILING = schema
    .identifier("connection")
    .parse("connection-019f5530-8000-7000-8000-0000000000c3");

/** A space other than the fixture's. */
const OTHER_SCOPE = "space-019f5530-8000-7000-8000-0000000000c1";

/** A connection the fixture's caller does not manage. */
const OTHER_CONNECTION = "connection-019f5530-8000-7000-8000-0000000000c2";

/** Read whether a connection leases, why, and whether its credential expires. */
async function authorized(fixture: TestConnection, reference: ObjectReference) {
    const row = await readConnection(fixture, reference);
    const isLeasable = Connection.isLeasable(row, fixture.environment.clock.now());

    return [isLeasable, Connection.authorization(row)?.reason ?? null, row.expiresAt !== null];
}

/** Read a connection's row. */
async function readConnection(fixture: TestConnection, reference: ObjectReference) {
    return nth(
        (await fixture.connections()).filter((each) => each.id === reference.id),
        0,
    );
}

/** Lend a connection to a request to the external API, answering its Authorization header. */
async function lease(fixture: TestConnection, reference: ObjectReference): Promise<string | null> {
    const leased = await fixture.bindAndLease(reference, new Request("https://api.test/items"));

    return leased.request.headers.get("authorization");
}

/** Start authorizing a connection as the owner in a session, redirected to the test URI. */
function authorize(fixture: TestConnection, reference: ObjectReference, session?: string) {
    return fixture.objects
        .mutate(fixture.context(session).access(), {
            id: RequestId.create(fixture.environment),
            calls: [
                connection.call("authorize", {
                    scope: fixture.scope.id,
                    id: reference.id,
                    redirectUri: REDIRECT,
                }),
            ],
        })
        .then(([written]) => written);
}

/** Complete a connection's authorization as the owner in a session with a redirect's parameters. */
function completeAuthorization(
    fixture: TestConnection,
    reference: ObjectReference,
    parameters: Record<string, string>,
    session?: string,
) {
    return fixture.objects
        .mutate(fixture.context(session).access(), {
            id: RequestId.create(fixture.environment),
            calls: [
                connection.call("complete", {
                    scope: fixture.scope.id,
                    id: reference.id,
                    parameters,
                }),
            ],
        })
        .then(([written]) => written);
}

test("authorize with code and PKCE", async () => {
    const fixture = await open();
    const registered = await fixture.staticIntegration();
    const reference = await create(fixture, {
        protocol: { kind: "authorization-code" },
        integration: registered,
        scopes: ["items:read"],
    });
    await fixture.control();

    // start the authorization and approve it at the server
    const { url } = await authorize(fixture, reference);
    const page = new URL(url);
    const redirect = await fixture.server.approve(url);
    const complete = (parameters: Record<string, string>, session?: string) =>
        refusal(completeAuthorization(fixture, reference, parameters, session));

    // refuse foreign sessions, issuers, codes and states
    const codeless = Object.fromEntries(Object.entries(redirect).filter(([key]) => key !== "code"));
    const refusals = [
        await complete(redirect, "session-two"),
        await complete({ ...redirect, iss: "https://evil.test" }),
        await complete(codeless),
        await complete({ ...redirect, state: "forged" }),
    ];
    const pending = await authorized(fixture, reference);
    const completed = await complete(redirect);
    const replayed = await complete(redirect);

    expect({
        page: [
            page.origin + page.pathname,
            page.searchParams.get("code_challenge_method"),
            page.searchParams.get("scope"),
        ],
        // find the connection by what the provider returns, and by nothing else
        named: [redirect["state"], "forged", `${fixture.scope.id}.nothing.00`].map((state) =>
            AuthorizationRequest.connection(present(state, "the state")),
        ),
        refusals,
        pending,
        completed,
        replayed,
        authorized: await authorized(fixture, reference),
        leased: await lease(fixture, reference),
    }).toEqual({
        page: ["https://auth.test/authorize", "S256", "items:read"],
        named: [reference, undefined, undefined],
        refusals: [
            ["FORBIDDEN", "SESSION_DENIED", "authorization is forbidden: starting session only"],
            [
                "BAD_REQUEST",
                "AUTHORIZATION_INVALID",
                "authorization response is invalid: expected issuer 'https://auth.test', got 'https://evil.test'",
            ],
            [
                "BAD_REQUEST",
                "AUTHORIZATION_INVALID",
                "authorization response is invalid: missing code",
            ],
            [
                "NOT_FOUND",
                "AUTHORIZATION_NOT_FOUND",
                "pending authorization for this state not found",
            ],
        ],
        pending: [false, "Pending", false],
        completed: "done",
        replayed: [
            "NOT_FOUND",
            "AUTHORIZATION_NOT_FOUND",
            "pending authorization for this state not found",
        ],
        authorized: [true, "Synced", true],
        leased: "Bearer access-1",
    });
});

test("lease client credentials", async () => {
    const fixture = await open();
    const registered = await fixture.staticIntegration();
    const reference = await create(fixture, {
        protocol: { kind: "client-credentials" },
        integration: registered,
    });

    // acquire the token and lease it
    const now = fixture.environment.clock.now();
    const renewals = await fixture.control();
    const first = await lease(fixture, reference);

    // lease a token near its expiry as it is, then refresh it once in the controller
    await jumpToExpiry(fixture, -1000);
    const near = await Promise.all([1, 2, 3].map(() => lease(fixture, reference)));
    await fixture.control();
    const refreshed = await lease(fixture, reference);

    // refuse a lapsed token the controller has yet to refresh
    await jumpToExpiry(fixture, 1000);
    const lapsed = await refusal(lease(fixture, reference));
    const tokenRequests = fixture.server.requests.filter(
        (request) => request.path === "https://auth.test/token",
    );

    expect({
        renewals,
        first,
        near,
        refreshed,
        lapsed,
        tokenRequests: tokenRequests.map((request) => request.body["grant_type"]),
    }).toEqual({
        // refresh the hour-long token a minute before it expires
        renewals: [now + 3_540_000],
        first: "Bearer access-1",
        near: ["Bearer access-1", "Bearer access-1", "Bearer access-1"],
        refreshed: "Bearer access-2",
        lapsed: [
            "SERVICE_UNAVAILABLE",
            "TOKEN_UNAVAILABLE",
            `connection '${reference.id}' token is unavailable: expired, and its controller will refresh it`,
        ],
        tokenRequests: ["client_credentials", "client_credentials"],
    });
});

/** Move the world to the fixture's one connection's token expiry, plus an offset. */
async function jumpToExpiry(fixture: TestConnection, offset: number): Promise<void> {
    const row = present((await fixture.connections())[0], "the connection");
    await fixture.simulation.jump(present(row.expiresAt, "the token's expiry") + offset);
}

/** Reach a connection's next renewal, answering the Authorization header it lends then. */
async function renewed(fixture: TestConnection, reference: ObjectReference) {
    await fixture.control();

    return await lease(fixture, reference);
}

test("back off failing refreshes", async () => {
    // fail the first two token requests of a client credentials connection
    const fixture = await open();
    const registered = await fixture.staticIntegration();
    fixture.server.failTokens([503, 503]);
    const reference = await create(fixture, {
        id: FAILING,
        protocol: { kind: "client-credentials" },
        integration: registered,
    });

    // refresh three times
    const now = fixture.environment.clock.now();
    const refresh = async () => {
        const renewals = await fixture.control();
        const row = await readConnection(fixture, reference);

        return {
            renewals,
            failures: row.failures,
            reason: Connection.authorization(row)?.reason ?? null,
        };
    };
    expect([await refresh(), await refresh(), await refresh()]).toEqual([
        // retry after the jittered refresh intervals, then refresh a minute before expiry
        { renewals: [now + 688], failures: 1, reason: "Failing" },
        { renewals: [now + 688 + 9737], failures: 2, reason: "Failing" },
        { renewals: [now + 688 + 9737 + 3_540_000], failures: 0, reason: "Synced" },
    ]);
});

test("keep tokens during refresh failures", async () => {
    // authorize a person's connection with a code
    const fixture = await open();
    const registered = await fixture.staticIntegration();
    const reference = await create(fixture, {
        protocol: { kind: "authorization-code" },
        integration: registered,
    });
    const caller = fixture.context().access();
    const [{ url }] = await fixture.objects.mutate(caller, {
        id: RequestId.create(fixture.environment),
        calls: [
            connection.call("authorize", {
                scope: fixture.scope.id,
                id: reference.id,
                redirectUri: REDIRECT,
            }),
        ],
    });
    await fixture.objects.mutate(caller, {
        id: RequestId.create(fixture.environment),
        calls: [
            connection.call("complete", {
                scope: fixture.scope.id,
                id: reference.id,
                parameters: await fixture.server.approve(url),
            }),
        ],
    });

    // fail the refresh due a second before expiry, leasing the same token meanwhile, then refresh on the next pass
    const before = await lease(fixture, reference);
    await jumpToExpiry(fixture, -1000);
    fixture.server.failTokens([503]);
    await fixture.control();
    const failing = await authorized(fixture, reference);
    const during = await lease(fixture, reference);
    await fixture.control();
    expect([failing, during, await authorized(fixture, reference)]).toEqual([
        [true, "Failing", true],
        before,
        [true, "Synced", true],
    ]);
});

test("register clients dynamically", async () => {
    const fixture = await open();
    const reference = await create(fixture, {
        protocol: { kind: "authorization-code" },
        resource: RESOURCE,
    });

    // discover the server, register a client and authorize with the resource indicator
    const { url } = await fixture.objects
        .mutate(fixture.context().access(), {
            id: RequestId.create(fixture.environment),
            calls: [
                connection.call("authorize", {
                    scope: fixture.scope.id,
                    id: reference.id,
                    redirectUri: REDIRECT,
                }),
            ],
        })
        .then(([written]) => written);
    await fixture.objects
        .mutate(fixture.context().access(), {
            id: RequestId.create(fixture.environment),
            calls: [
                connection.call("complete", {
                    scope: fixture.scope.id,
                    id: reference.id,
                    parameters: await fixture.server.approve(url),
                }),
            ],
        })
        .then(([written]) => written);
    const [row] = await fixture.connections();

    expect({
        resource: new URL(url).searchParams.get("resource"),
        isRegistered: row?.integration !== null,
        paths: fixture.server.requests.map((request) => request.path),
        leased: await lease(fixture, reference),
    }).toEqual({
        resource: RESOURCE,
        isRegistered: true,
        paths: [
            "https://mcp.test/.well-known/oauth-protected-resource/mcp",
            "https://auth.test/.well-known/oauth-authorization-server",
            "https://auth.test/register",
            "https://auth.test/token",
        ],
        leased: "Bearer access-1",
    });
});

test("poll device authorization", async () => {
    const fixture = await open();
    fixture.server.account = { sub: "ada", email: "ada@example.org" };
    const registered = await fixture.staticIntegration();
    const reference = await create(fixture, {
        protocol: { kind: "device-code" },
        integration: registered,
    });
    const { url, userCode } = await fixture.objects
        .mutate(fixture.context().access(), {
            id: RequestId.create(fixture.environment),
            calls: [connection.call("authorize", { scope: fixture.scope.id, id: reference.id })],
        })
        .then(([written]) => written);

    // poll while pending and after approval
    const now = fixture.environment.clock.now();
    const waiting = await fixture.control();
    fixture.server.approveDevice(present(userCode, "the user code"));
    await fixture.control();

    expect({
        url,
        userCode,
        waiting,
        authorized: await authorized(fixture, reference),
        title: (await readConnection(fixture, reference)).title,
        leased: await lease(fixture, reference),
        renewed: await renewed(fixture, reference),
    }).toEqual({
        url: "https://auth.test/activate",
        userCode: "USER-1",
        waiting: [now + 1000],
        authorized: [true, "Synced", true],
        title: "ada@example.org",
        leased: "Bearer access-1",
        renewed: "Bearer access-2",
    });
});

test("handle slowed device polls", async () => {
    // start two device authorizations
    const fixture = await open();
    const registered = await fixture.staticIntegration();
    const start = async () => {
        const reference = await create(fixture, {
            protocol: { kind: "device-code" },
            integration: registered,
        });
        const { userCode } = await fixture.objects
            .mutate(fixture.context().access(), {
                id: RequestId.create(fixture.environment),
                calls: [
                    connection.call("authorize", { scope: fixture.scope.id, id: reference.id }),
                ],
            })
            .then(([written]) => written);

        return { reference, userCode: present(userCode, "the user code") };
    };
    const slowed = await start();
    const expired = await start();
    const invalid = await start();
    fixture.server.answerDevice(slowed.userCode, "slow_down");

    // poll each at its interval
    const now = fixture.environment.clock.now();
    const waits = async () =>
        (await fixture.control())
            .map((renewAt) => Number(renewAt) - now)
            .toSorted((left, right) => left - right);
    const first = await waits();
    const later = await waits();
    const rows = await fixture.objects.database.select().from(authorizationRequest.table);
    const labels = new Map([
        [slowed.reference.id, "slowed"],
        [expired.reference.id, "expired"],
        [invalid.reference.id, "invalid"],
    ]);
    const intervals = Object.fromEntries(
        rows.map((row) => [
            present(labels.get(row.parentId), "a started connection"),
            row.interval,
        ]),
    );

    // record each refusal
    fixture.server.answerDevice(slowed.userCode, "access_denied");
    fixture.server.answerDevice(expired.userCode, "expired_token");
    fixture.server.answerDevice(invalid.userCode, "invalid_grant");
    await fixture.control();
    await fixture.control();
    expect({
        first,
        later,
        intervals,
        denied: await authorized(fixture, slowed.reference),
        expired: await authorized(fixture, expired.reference),
        invalid: await authorized(fixture, invalid.reference),
    }).toEqual({
        first: [1000, 1000, 6000],
        later: [2000, 2000, 6000],
        intervals: { expired: 1, invalid: 1, slowed: 6 },
        denied: [false, "Denied", false],
        expired: [false, "Expired", false],
        invalid: [false, "Failing", false],
    });
});

test.each([
    ["an expired", "expired_token", "Expired"],
    ["a denied", "access_denied", "Denied"],
] as const)("authorize %s connection again", async (_name, answer, reason) => {
    // refuse a device authorization
    const fixture = await open();
    const registered = await fixture.staticIntegration();
    const reference = await create(fixture, {
        protocol: { kind: "device-code" },
        integration: registered,
    });
    const start = async () => {
        const [{ userCode }] = await fixture.objects.mutate(fixture.context().access(), {
            id: RequestId.create(fixture.environment),
            calls: [connection.call("authorize", { scope: fixture.scope.id, id: reference.id })],
        });

        return present(userCode, "the user code");
    };
    fixture.server.answerDevice(await start(), answer);
    await fixture.control();
    const refused = await authorized(fixture, reference);

    // authorize it again, and approve that
    const userCode = await start();
    const waiting = await authorized(fixture, reference);
    fixture.server.approveDevice(userCode);
    await fixture.control();
    await fixture.control();

    expect({ refused, waiting, approved: await authorized(fixture, reference) }).toEqual({
        refused: [false, reason, false],
        waiting: [false, "Pending", false],
        approved: [true, "Synced", true],
    });
});

test("revoke and destroy credentials", async () => {
    const fixture = await open();
    const registered = await fixture.staticIntegration();
    const reference = await create(fixture, {
        protocol: { kind: "authorization-code" },
        integration: registered,
    });
    const { url } = await fixture.objects
        .mutate(fixture.context().access(), {
            id: RequestId.create(fixture.environment),
            calls: [
                connection.call("authorize", {
                    scope: fixture.scope.id,
                    id: reference.id,
                    redirectUri: REDIRECT,
                }),
            ],
        })
        .then(([written]) => written);
    await fixture.objects
        .mutate(fixture.context().access(), {
            id: RequestId.create(fixture.environment),
            calls: [
                connection.call("complete", {
                    scope: fixture.scope.id,
                    id: reference.id,
                    parameters: await fixture.server.approve(url),
                }),
            ],
        })
        .then(([written]) => written);

    // delete it, let its controller withdraw the credential, and refuse to lease it
    await fixture.objects
        .mutate(fixture.context().access(), {
            id: RequestId.create(fixture.environment),
            calls: [connection.call("delete", { scope: fixture.scope.id, id: reference.id })],
        })
        .then(([written]) => written);
    await fixture.control();

    expect({
        revoked: fixture.server.revoked,
        rows: await fixture.connections(),
        leased: await refusal(lease(fixture, reference)),
    }).toEqual({
        revoked: ["refresh-1"],
        rows: [],
        leased: [
            "FORBIDDEN",
            "PERMISSION_DENIED",
            `permission 'connection.bind' is forbidden: user 'universe/${OWNER}' cannot bind connection '${reference.scope}/${reference.id}'`,
        ],
    });
});

test("install through issuing apps", async () => {
    // serve an issuer that mints a token of each installation it reads from the setup redirect
    const calls: string[] = [];
    const called = (method: string, installation: string, caller: { subject?: Subject }) =>
        calls.push(`${method} ${installation} by ${caller.subject?.id}`);
    const fixture = await TestConnection.open({
        issuer: testIssuer.implement({
            methods: {
                issue: {
                    prepare: async (context) => {
                        called("issue", context.input.installation, context.caller);

                        return { accessToken: "ghs_installation", tokenType: "token" };
                    },
                    handle: async (context) => context.prepared,
                },
                uninstall: {
                    prepare: async (context) => {
                        called("uninstall", context.input.installation, context.caller);

                        return {};
                    },
                    handle: async (context) => context.prepared,
                },
                installation: async (call) => ({
                    installation: present(
                        call.input.parameters["installation_id"],
                        "the installation",
                    ),
                }),
            },
        }),
    });
    onTestFinished(() => fixture.close());

    // register the app as issued by the installation, refusing a key beside it
    const app = {
        title: "Example",
        scope: fixture.scope.id,
        issuer: await fixture.createIssuer(),
        endpoints: {
            installation: "https://github.test/apps/destack-test/installations/new",
            isIssuerReturned: false,
        },
        clientId: "Iv1.app",
        authentication: "none" as const,
        redirectUris: ["https://app.test/setup"],
    };
    const register = (input: CallInput<typeof integration, "create">) =>
        fixture.objects
            .mutate(fixture.context().access(), {
                id: RequestId.create(fixture.environment),
                calls: [integration.call("create", input)],
            })
            .then(([written]) => written);
    const keyed = await refusal(
        register({
            ...app,
            secret: "-----BEGIN RSA PRIVATE KEY-----",
        }),
    );
    const created = await register(app);
    const reference = await create(fixture, {
        protocol: { kind: "installation" },
        integration: integration.reference(fixture.scope.id, created.id),
    });

    // install it from the installation page, completing with the installation the redirect returns
    const { url } = await fixture.objects
        .mutate(fixture.context().access(), {
            id: RequestId.create(fixture.environment),
            calls: [
                connection.call("authorize", {
                    scope: fixture.scope.id,
                    id: reference.id,
                    redirectUri: "https://app.test/setup",
                }),
            ],
        })
        .then(([written]) => written);
    const state = present(new URL(url).searchParams.get("state"), "the state");
    await fixture.objects
        .mutate(fixture.context().access(), {
            id: RequestId.create(fixture.environment),
            calls: [
                connection.call("complete", {
                    scope: fixture.scope.id,
                    id: reference.id,
                    parameters: { installation_id: "4242", setup_action: "install", state },
                }),
            ],
        })
        .then(([written]) => written);

    // obtain the installation token in the controller, lease it, then delete the connection for the controller to uninstall
    await fixture.control();
    const leased = await lease(fixture, reference);
    const { subject } = await readConnection(fixture, reference);
    await fixture.objects
        .mutate(fixture.context().access(), {
            id: RequestId.create(fixture.environment),
            calls: [connection.call("delete", { scope: fixture.scope.id, id: reference.id })],
        })
        .then(([written]) => written);
    await fixture.control();

    // ask the issuer as the connection installation for the token and the uninstallation
    const installation = fixture.tokens.options.consumer.id;
    expect({
        keyed,
        page: `${new URL(url).origin}${new URL(url).pathname}`,
        subject,
        leased,
        calls,
    }).toEqual({
        keyed: [
            "BAD_REQUEST",
            "SECRET_INVALID",
            "client secret is invalid: unsupported for installed apps' integrations",
        ],
        page: "https://github.test/apps/destack-test/installations/new",
        subject: "4242",
        leased: "token ghs_installation",
        calls: [`issue 4242 by ${installation}`, `uninstall 4242 by ${installation}`],
    });
});

test("send keys without storing them", async () => {
    const fixture = await open();
    const key = "sk-test-0123456789";
    const reference = await create(fixture, {
        protocol: { kind: "key", header: "x-api-key" },
        material: { kind: "key", key },
    });
    await fixture.control();
    const leased = await fixture.bindAndLease(reference, new Request("https://api.test/items"));

    // list the tables whose rows contain the key
    const leaking: string[] = [];
    for (const [name, rows] of Object.entries(await fixture.dump())) {
        if (JSON.stringify(rows).includes(key)) {
            leaking.push(name);
        }
    }

    expect({
        header: leased.request.headers.get("x-api-key"),
        authorized: await authorized(fixture, reference),
        leaking,
    }).toEqual({
        header: key,
        authorized: [true, "Synced", false],
        leaking: [],
    });
});

test("refresh two connections that got one account at once", async () => {
    // sign in twice before either one is stored, as within the same second
    const fixture = await open();
    const registered = await fixture.staticIntegration();
    const protocol = { kind: "authorization-code" } as const;
    const first = await create(fixture, { protocol, integration: registered });
    const second = await create(fixture, { protocol, integration: registered });
    for (const reference of [first, second]) {
        const { url } = await authorize(fixture, reference);
        await completeAuthorization(fixture, reference, await fixture.server.approve(url));
        await fixture.objects.database.transaction(
            async (transaction) =>
                await transaction
                    .update(connection.table)
                    .set({ subject: "ada" })
                    .where(eq(connection.table.id, connection.identifier(reference.id))),
        );
    }

    // renew both, now that the server says who they are for
    fixture.server.account = { sub: "ada", email: "ada@example.org" };
    expect([await renewed(fixture, first), await renewed(fixture, second)]).toEqual([
        "Bearer access-3",
        "Bearer access-6",
    ]);
});

test("connect each external account once", async () => {
    // sign in as ada, and with the same account for another connection
    const fixture = await open();
    const registered = await fixture.staticIntegration();
    const protocol = { kind: "authorization-code" } as const;
    const connect = async () => {
        const created = await create(fixture, { protocol, integration: registered });
        await fixture.control();

        return created;
    };
    const signIn = async (reference: ObjectReference, sub: string) => {
        fixture.server.account = { sub, email: `${sub}@example.org` };
        const { url } = await authorize(fixture, reference);
        const refused = await refusal(
            completeAuthorization(fixture, reference, await fixture.server.approve(url)),
        );
        const { subject, title } = await readConnection(fixture, reference);

        return { refused, subject, title };
    };
    const first = await connect();
    const signedIn = await signIn(first, "ada");
    const second = await connect();
    const again = await signIn(second, "ada");
    const other = await signIn(second, "bob");

    // refuse another account for one, and connect the first again once its credential is gone
    const changed = await signIn(first, "carol");
    await fixture.objects.mutate(fixture.context().access(), {
        id: RequestId.create(fixture.environment),
        calls: [connection.call("delete", { scope: fixture.scope.id, id: first.id })],
    });
    const third = await create(fixture, { protocol, integration: registered });
    const early = await signIn(third, "ada");
    await fixture.control();
    const returned = await signIn(third, "ada");
    const ada = { refused: "done", subject: "ada", title: "ada@example.org" };
    const taken = {
        refused: [
            "CONFLICT",
            "ACCOUNT_EXISTS",
            `account already exists: connection '${first.id}' has it`,
        ],
        subject: null,
        title: null,
    };
    expect({ signedIn, again, other, changed, early, returned }).toEqual({
        signedIn: ada,
        again: taken,
        early: taken,
        other: { refused: "done", subject: "bob", title: "bob@example.org" },
        changed: {
            ...ada,
            refused: [
                "BAD_REQUEST",
                "ACCOUNT_INVALID",
                `account is invalid: connection '${first.id}' has another one`,
            ],
        },
        returned: ada,
    });
});

test("connect an account in one call", async () => {
    // start a sign-in twice, for one waiting connection
    const fixture = await open();
    const caller = () => fixture.context().access();
    const mutate = async <Result>(call: Call<Result>) =>
        await fixture.objects
            .mutate(caller(), { id: RequestId.create(fixture.environment), calls: [call] })
            .then(([written]) => written);
    const connect = async (scopes: string[]) => {
        const spec = {
            resource: RESOURCE,
            scopes,
            protocol: { kind: "authorization-code" as const },
        };
        const started = await mutate(
            connection.call("connect", { scope: fixture.scope.id, spec, redirectUri: REDIRECT }),
        );

        return { id: started.id, url: present(started.url, "the page") };
    };
    const approve = async ({ id, url }: { readonly id: string; readonly url: string }) =>
        await refusal(
            completeAuthorization(
                fixture,
                connection.reference(fixture.scope.id, connection.identifier(id)),
                await fixture.server.approve(url),
            ),
        );
    fixture.server.account = { sub: "ada", email: "ada@example.org" };
    const abandoned = await connect(["items:read"]);
    const first = await connect(["items:read"]);
    const signedIn = await approve(first);

    // ask for a further scope, beside the granted one
    const wider = await mutate(
        connection.call("authorize", {
            scope: fixture.scope.id,
            id: connection.identifier(first.id),
            redirectUri: REDIRECT,
            scopes: ["items:write"],
        }),
    );
    const widened = await approve({ id: first.id, url: wider.url });

    // sign in to the same account again, with fewer scopes and then with all
    const fewer = await approve(await connect(["items:read"]));
    const again = await approve(await connect(["items:read", "items:write"]));
    await fixture.control();
    const rows = await fixture.connections();
    expect({
        isReused: abandoned.id === first.id,
        signedIn,
        scopes: new URL(wider.url).searchParams.get("scope"),
        hints: [first.url, wider.url].map((url) => new URL(url).searchParams.get("login_hint")),
        widened,
        fewer,
        again,
        rows: rows.map(({ id, title, granted }) => ({ id, title, granted })),
    }).toEqual({
        isReused: true,
        signedIn: "done",
        scopes: "items:read items:write",
        hints: [null, "ada@example.org"],
        widened: "done",
        fewer: [
            "CONFLICT",
            "ACCOUNT_EXISTS",
            `account already exists: connection '${first.id}' has it`,
        ],
        again: "done",
        rows: [{ id: first.id, title: "ada@example.org", granted: ["items:read", "items:write"] }],
    });
});

test("connect a key in one call", async () => {
    // connect with a key, and refuse material of another kind
    const fixture = await open();
    const spec = {
        resource: "https://api.stripe.test",
        protocol: { kind: "key", header: "authorization", scheme: "Bearer" },
    } as const;
    const connect = async (material: Material) =>
        await fixture.objects
            .mutate(fixture.context().access(), {
                id: RequestId.create(fixture.environment),
                calls: [
                    connection.call("connect", {
                        scope: fixture.scope.id,
                        spec,
                        title: "Stripe",
                        material,
                    }),
                ],
            })
            .then(([written]) => written);
    const connected = await connect({ kind: "key", key: "sk-test-0123456789" });
    const refused = await refusal(
        connect({ kind: "mtls", certificate: "certificate", privateKey: "key" }),
    );

    // lease it without a controller run
    const reference = connection.reference(fixture.scope.id, connected.id);
    const row = await readConnection(fixture, reference);
    expect({
        connected,
        title: row.title,
        progress: connection.progress(row),
        refused,
        authorized: await authorized(fixture, reference),
    }).toEqual({
        connected: { id: reference.id },
        title: "Stripe",
        progress: "current",
        refused: [
            "BAD_REQUEST",
            "MATERIAL_INVALID",
            "a key connection sends key material, not mtls",
        ],
        authorized: [true, "Synced", false],
    });
});

test("connect an account of one space as two people", async () => {
    // let bea manage the space beside ada
    const fixture = await open();
    await fixture.addOwner(BEA);
    const start = async (person: typeof OWNER) => {
        const caller = fixture.context("session-one", person).access();
        const spec = {
            resource: RESOURCE,
            scopes: ["items:read"],
            protocol: { kind: "authorization-code" as const },
        };
        const [{ id, url }] = await fixture.objects.mutate(caller, {
            id: RequestId.create(fixture.environment),
            calls: [
                connection.call("connect", {
                    scope: fixture.scope.id,
                    spec,
                    redirectUri: REDIRECT,
                }),
            ],
        });

        return { id, url: present(url, "the page"), caller };
    };
    const complete = async ({ id, url, caller }: Awaited<ReturnType<typeof start>>) =>
        await refusal(
            fixture.objects.mutate(caller, {
                id: RequestId.create(fixture.environment),
                calls: [
                    connection.call("complete", {
                        scope: fixture.scope.id,
                        id,
                        parameters: await fixture.server.approve(url),
                    }),
                ],
            }),
        );

    // start one for each, then sign both in with the same account
    const first = await start(OWNER);
    const second = await start(BEA);
    fixture.server.account = { sub: "team", email: "team@example.org" };
    const signedIn = await complete(first);
    const before = await fixture.secrets();
    const refused = await complete(second);
    const after = await fixture.secrets();

    // sign bea in with another account, and ada with the first one again
    fixture.server.account = { sub: "bea", email: "bea@example.org" };
    const other = await complete(await start(BEA));
    fixture.server.account = { sub: "team", email: "team@example.org" };
    const again = await complete(await start(OWNER));
    await fixture.control();
    const rows = await fixture.connections();
    expect({
        signedIn,
        refused,
        isUnchanged: JSON.stringify(before) === JSON.stringify(after),
        other,
        again,
        rows: rows
            .map(({ id, ownerId, title }) => ({ id, ownerId, title }))
            .toSorted((left, right) => String(left.title).localeCompare(String(right.title))),
    }).toEqual({
        signedIn: "done",
        refused: [
            "CONFLICT",
            "ACCOUNT_EXISTS",
            `account already exists: connection '${first.id}' has it`,
        ],
        isUnchanged: true,
        other: "done",
        again: "done",
        rows: [
            { id: second.id, ownerId: BEA, title: "bea@example.org" },
            { id: first.id, ownerId: OWNER, title: "team@example.org" },
        ],
    });
});

test("store no secret of a refused request", async () => {
    // write a secret beside two creations of one name, which refuse the request
    const spec: ConnectionSpec = {
        resource: "https://api.stripe.test",
        scopes: [],
        protocol: { kind: "key", header: "x-api-key" },
    };
    const material = { kind: "key", key: "sk-test-0123456789" } as const;
    const refuse = async (write: (scope: string, id: Connection["id"]) => Call) => {
        const fixture = await open();
        const scope = fixture.scope.id;
        const { id } = await create(fixture, { protocol: spec.protocol });
        const before = await fixture.connections();
        const twin = connection.call("create", {
            scope,
            ...TEST_CONNECTION.provision(),
            name: "twin",
            spec,
        });
        const refused = await refusal(
            fixture.objects.mutate(fixture.context().access(), {
                id: RequestId.create(fixture.environment),
                calls: [write(scope, connection.identifier(id)), twin, twin],
            }),
        );
        const integrations = await fixture.database.select().from(integration.table);

        return {
            code: refused[1],
            isUnchanged: canonicalize(before) === canonicalize(await fixture.connections()),
            integrations,
            secrets: await fixture.secrets(),
        };
    };

    // refuse every method that stores a secret
    const results = [
        await refuse((scope) => connection.call("connect", { scope, spec, material })),
        await refuse((scope, id) => connection.call("rotate", { scope, id, material })),
        await refuse((scope) =>
            integration.call("create", {
                scope,
                title: "Items",
                issuer: { kind: "server", url: "https://auth.example.org" },
                endpoints: { isIssuerReturned: true },
                clientId: "client",
                authentication: "client_secret_basic",
                redirectUris: [REDIRECT],
                secret: "client-secret",
            }),
        ),
    ];
    const refused = { code: "OBJECT_EXISTS", isUnchanged: true, integrations: [], secrets: [] };
    expect(results).toEqual([refused, refused, refused]);
});

test("renew the connection of another manager", async () => {
    // connect a team's account as the owner
    const fixture = await open();
    await fixture.addOwner(BEA);
    fixture.server.account = { sub: "team", email: "team@example.org" };
    const reference = await authorizeCode(fixture, await fixture.staticIntegration());
    const target = { scope: fixture.scope.id, id: connection.identifier(reference.id) };

    // sign in to the same account again as bea
    const mutate = async <Result>(call: Call<Result>) =>
        await fixture.objects
            .mutate(fixture.context("session-one", BEA).access(), {
                id: RequestId.create(fixture.environment),
                calls: [call],
            })
            .then(([written]) => written);
    const { url } = await mutate(
        connection.call("authorize", { ...target, redirectUri: REDIRECT }),
    );
    const parameters = await fixture.server.approve(url);
    await mutate(connection.call("complete", { ...target, parameters }));

    // record who did it, and leave the connection to its owner
    const calls = await auditedCalls(fixture.database);
    const completed = calls.filter((entry) => entry.method === "connection.complete");
    const [row] = await fixture.connections();
    expect({
        owner: row?.ownerId,
        completed: completed.map((entry) => entry.execution.context.caller.subject?.id),
    }).toEqual({ owner: OWNER, completed: [OWNER, BEA] });
});

test("rotate refresh tokens", async () => {
    const fixture = await open();
    const registered = await fixture.staticIntegration();
    const reference = await authorizeCode(fixture, registered);

    // reach the token's expiry and let the controller refresh it with the refresh token
    await jumpToExpiry(fixture, 0);
    await fixture.control();
    const refreshed = [await lease(fixture, reference), await authorized(fixture, reference)];

    // revoke the grant at the server, then reach the expiry again
    fixture.server.revoke();
    await jumpToExpiry(fixture, 0);
    await fixture.control();

    expect({ refreshed, expired: await authorized(fixture, reference) }).toEqual({
        refreshed: ["Bearer access-2", [true, "Synced", true]],
        expired: [false, "Expired", false],
    });
});

test("answer without secrets", async () => {
    const fixture = await open();
    const registered = await fixture.staticIntegration();
    const reference = await authorizeCode(fixture, registered);
    await fixture.objects
        .mutate(fixture.context().access(), {
            id: RequestId.create(fixture.environment),
            calls: [
                connection.call("authorize", {
                    scope: fixture.scope.id,
                    id: reference.id,
                    redirectUri: REDIRECT,
                }),
            ],
        })
        .then(([written]) => written);

    // read every object through the package's reading procedures
    const read = { scope: fixture.scope.id };
    const answers = JSON.stringify([
        await fixture.objects.query(fixture.context().access(), connection.call("list", read)),
        await fixture.objects.query(
            fixture.context().access(),
            connection.call("get", { ...read, id: reference.id }),
        ),
        await fixture.objects.query(fixture.context().access(), integration.call("list", read)),
        await fixture.objects.query(
            fixture.context().access(),
            authorizationRequest.call("list", read),
        ),
    ]);

    // list the tokens, client secret, pending verifier and session an answer has
    const pending = nth(await fixture.database.select().from(authorizationRequest.table), 0);
    const credentials = [
        "access-1",
        "refresh-1",
        fixture.server.clientSecret,
        present(pending.verifier, "the pending verifier"),
        pending.session,
    ];

    expect(credentials.filter((credential) => answers.includes(credential))).toEqual([]);
});

/** Authorize a code connection of an integration through the test server, returning it. */
async function authorizeCode(
    fixture: TestConnection,
    registered: ObjectReference,
): Promise<ObjectReference> {
    const reference = await create(fixture, {
        protocol: { kind: "authorization-code" },
        integration: registered,
    });

    // let the controller find it pending first, as a running host does
    await fixture.control();
    const { url } = await fixture.objects
        .mutate(fixture.context().access(), {
            id: RequestId.create(fixture.environment),
            calls: [
                connection.call("authorize", {
                    scope: fixture.scope.id,
                    id: reference.id,
                    redirectUri: REDIRECT,
                }),
            ],
        })
        .then(([written]) => written);
    await fixture.objects
        .mutate(fixture.context().access(), {
            id: RequestId.create(fixture.environment),
            calls: [
                connection.call("complete", {
                    scope: fixture.scope.id,
                    id: reference.id,
                    parameters: await fixture.server.approve(url),
                }),
            ],
        })
        .then(([written]) => written);

    return reference;
}

test("require the kind's client", async () => {
    const fixture = await open();
    const created = (input: Parameters<typeof create>[1]) => refusal(create(fixture, input));

    // create a client credentials connection without an integration, and an authorization code one whose resource's server registers its client
    expect([
        await created({ protocol: { kind: "client-credentials" } }),
        await created({ protocol: { kind: "authorization-code" } }),
    ]).toEqual([
        [
            "BAD_REQUEST",
            "INTEGRATION_REQUIRED",
            "integration is required: a client-credentials connection needs its integration",
        ],
        "done",
    ]);
});

test("exchange managed tokens", async () => {
    const fixture = await open();
    const registered = await fixture.staticIntegration();
    const exchange = (source: ObjectReference) =>
        refusal(
            create(fixture, {
                protocol: { kind: "token-exchange", source },
                integration: registered,
            }),
        );

    // name another scope's connection, then one of this scope the caller does not manage
    const elsewhere = connection.reference(OTHER_SCOPE, OTHER_CONNECTION);
    const unmanaged = connection.reference(fixture.scope.id, OTHER_CONNECTION);
    expect([await exchange(elsewhere), await exchange(unmanaged)]).toEqual([
        [
            "FORBIDDEN",
            "EXCHANGE_SOURCE_DENIED",
            `token exchange source is forbidden: must be a connection of '${fixture.scope.id}'`,
        ],
        [
            "FORBIDDEN",
            "PERMISSION_DENIED",
            `permission 'connection.manage' is forbidden: user 'universe/${OWNER}' cannot manage connection '${fixture.scope.id}/${OTHER_CONNECTION}'`,
        ],
    ]);

    // exchange the token of a connection the caller manages
    const own = await create(fixture, {
        protocol: { kind: "authorization-code" },
        integration: registered,
    });
    const exchanged = await create(fixture, {
        protocol: { kind: "token-exchange", source: own },
        integration: registered,
    });
    expect((await readConnection(fixture, exchanged)).spec.protocol).toEqual({
        kind: "token-exchange",
        source: own,
    });
});

/** Create an authorized key connection as the owner, answering its identifier. */
async function createKey(fixture: TestConnection) {
    const created = await fixture.objects
        .mutate(fixture.context().access(), {
            id: RequestId.create(fixture.environment),
            calls: [
                connection.call("create", {
                    scope: fixture.scope.id,
                    ...TEST_CONNECTION.provision(),
                    name: "key",
                    spec: {
                        ...TEST_CONNECTION.spec,
                        protocol: { kind: "key", header: "x-api-key" },
                    },
                }),
            ],
        })
        .then(([written]) => written);
    await fixture.objects.mutate(fixture.context().access(), {
        id: RequestId.create(fixture.environment),
        calls: [
            connection.call("rotate", {
                scope: fixture.scope.id,
                id: created.id,
                material: { kind: "key", key: "sk-test-0123456789" },
            }),
        ],
    });
    await fixture.control();

    return created.id;
}

test("lease to bound installations", async () => {
    const fixture = await open();
    const id = await createKey(fixture);
    const reference = connection.reference(fixture.scope.id, id);
    const bridge = principal.installation.reference(
        fixture.scope.id,
        "installation-01996ab0-0000-7000-8000-0000000000b1",
    );
    const other = principal.installation.reference(
        fixture.scope.id,
        "installation-01996ab0-0000-7000-8000-0000000000b2",
    );
    const leaseAs = (installation: typeof bridge) =>
        refusal(
            fixture
                .lease(reference, new Request("https://api.test/items"), installation)
                .then((leased) => leased.request.headers.get("x-api-key")),
        );
    const bind = (ids: readonly string[]) => fixture.bind(fixture.scope.id, bridge, ids);

    // refuse before leasing, lease to the declared bridge alone, and refuse again once reclaimed
    const before = await leaseAs(bridge);
    await bind([id]);
    const leased = [await leaseAs(bridge), await leaseAs(other)];
    await bind([]);
    const hidden = ["NOT_FOUND", "SCOPE_NOT_FOUND", `scope '${fixture.scope.id}' not found`];

    expect({ before, leased, reclaimed: await leaseAs(bridge) }).toEqual({
        before: hidden,
        leased: ["done", hidden],
        reclaimed: hidden,
    });

    // lease to a granted installation, also once its declarations change, until released
    const consume = (method: "bindConsumer" | "releaseConsumer") =>
        fixture.objects.mutate(fixture.context().access(), {
            id: RequestId.create(fixture.environment),
            calls: [connection.call(method, { scope: fixture.scope.id, id, consumer: bridge })],
        });
    await consume("bindConsumer");
    await bind([]);
    const granted = await leaseAs(bridge);
    await consume("releaseConsumer");
    expect({ granted, released: await leaseAs(bridge) }).toEqual({
        granted: "done",
        released: hidden,
    });
});
