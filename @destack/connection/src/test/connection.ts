import { PackageVersion, type PackageId } from "@destack/package";
import { defineDatabase, defineTable, eq, TABLE, Table, text } from "@destack/db";
import { ControlLoop, type DatabaseConnection } from "@destack/db/database";
import { TOKEN_LIFETIME_MILLISECONDS, Pkce } from "@destack/access/token";
import { Account, account, space } from "@destack/account/object";
import { AccessContext, Authentication, Caller, principal, relation, Role } from "@destack/access";
import { TestAccess } from "@destack/access/test";
import { INSTALLATIONS } from "@destack/account/test";
import { TestDatabase } from "@destack/db/test";
import {
    defineObject,
    type ObjectType,
    Egress,
    Package,
    PackageMount,
    type Fetch,
    tablesOf,
} from "@destack/object";
import {
    ObjectConnectionHost,
    Health,
    defineServer,
    ObjectStore,
    Server,
    RequestContext,
} from "@destack/object/server";
import {
    testLocal,
    testEvents,
    TestBearer,
    testCallKey,
    testServerContext,
} from "@destack/object/test";
import type { EventStore } from "@destack/event/store";
import { Identifier, present, schema, Uuid } from "@destack/schema";
import { defineConnection } from "../declare/connection.ts";
import { deployment, installationRevision, installation } from "@destack/installation/object";
import { secret, vault } from "@destack/vault/object";
import { secretServer, secretVersionServer, vaultServer } from "@destack/vault/server";
import { vaultTables } from "@destack/vault/stack";
import vaultPackage from "@destack/vault/package";
import { ResourceContext } from "@destack/resource/context";
import { RequestId, ObjectReference, Scope, Subject } from "@destack/sync";
import { onTestFinished } from "@destack/test";
import {
    type ObjectClient,
    type ObjectsOf,
    ObjectConnection,
    ObjectCollection,
} from "@destack/object/client";
import { Connection, integration, connection, type IntegrationIssuer } from "../object/index.ts";
import { ISSUING, testIssuer } from "./issuer.ts";
import {
    integrationServer,
    connectionServer,
    IntegrationWebhookServer,
    loanServer,
    receiverServer,
    watchServer,
    Runner,
    ConnectionCredential,
} from "../server/index.ts";
import connectionPackage, { CONNECTION_INSTALLATION } from "../package.ts";
import { ConnectionRequest } from "../credential/request.ts";
import { integrationTables, connectionTables } from "../stack/index.ts";
import { type Environment, TaskGroup } from "@destack/environment";
import { Simulation } from "@destack/environment/simulation";
import objectPackage from "@destack/object/package";
import { argument, plural, t } from "@destack/locale";
import { testSimulation } from "@destack/test/world";

/** The issuer of the test authorization server. */
export const ISSUER = "https://auth.test";

/** The name of the installation serving the fixture's issuer. */
const ISSUER_NAME = "issuer";

/** The serving space's issuing installation. */
const ISSUER_INSTALLATION = schema
    .identifier("installation")
    .parse("installation-01a1134b-0000-7000-8000-00000000155e");

/** A protected resource whose metadata lists the test authorization server. */
export const RESOURCE = "https://mcp.test/mcp";

/** The declaration the tests' connections satisfy: the test server's API, no scopes required. */
export const TEST_CONNECTION = defineConnection({
    name: "api",
    title: "Items",
    spec: { resource: RESOURCE, protocol: { kind: "authorization-code" } },
});

/** How long the test server's access tokens last, in seconds. */
const TOKEN_SECONDS = 3600;

/** The origin clients call a fixture's connections at, in process. */
const ORIGIN = "https://connection.test";

/** The seed of the simulated world a fixture opens when its test gives none. */
const WORLD_SEED = 1;

/** The moment the world a fixture opens starts at, paused there: 2026-10-01T00:00:00Z. */
const WORLD_START = Date.UTC(2026, 9, 1);

/** The node the connections run as in a world a fixture opens. */
const WORLD_NODE = "connection";

/** The person owning the fixture's scopes. */
export const OWNER = schema.identifier("user").parse("user-01a1134b-0000-7000-8000-00000000c0de");

/** The machine serving the space, consuming its credentials. */
const INSTALLATION = schema
    .identifier("installation")
    .parse("installation-01a1134b-0000-7000-8000-00000000c4ed");

/** The tables a vault's checks read, which a space's database replicates. */
const SPACE_REPLICATED: readonly Table[] = [
    account.table,
    space.table,
    installation.table,
    installationRevision.table,
    deployment.table,
];

/** The spaces placed in the scopes of a primary, as the directory places them. */
export const placementTable = defineTable(
    "placement",
    {
        /** The placed space. */
        id: text("id").primaryKey(),
        /** The scope the space lives in. */
        scope: text("scope").notNull(),
    },
    { log: {} },
);

/** A space placed in a scope as a principal inside it, as directory placements do. */
export const placement = defineObject({
    name: "placement",
    plural: "placements",
    title: t`${plural(argument("count"), { one: "placement", other: "placements" })}`,
    mapping: {
        table: placementTable,
        id: "id",
        scope: "scope",
        attributes: {},
        relations: { self: { column: "id", scope: Scope.universe.id } },
    },
    access: {
        relations: { self: { subjects: [principal.space], grantedBy: null } },
        permissions: { read: relation("self") },
    },
});

/** A database of connections and their vaults, as a space stores it. */
export const connectionDatabase = defineDatabase({
    name: "connection",
    ...tablesOf({
        packages: [objectPackage],
        follows: [],
        tables: [...connectionTables, ...integrationTables, ...vaultTables],
    }),
    replicated: SPACE_REPLICATED,
});

/** How a test server answers a device authorization's poll: approved, or an RFC 8628 3.5 error. */
export type DeviceAnswer =
    | "approved"
    | "authorization_pending"
    | "slow_down"
    | "access_denied"
    | "expired_token"
    | "invalid_grant";

/** An authorization server in memory, issuing numbered tokens that rotate on refresh. */
export class TestAuthorizationServer {
    /** The client secret of the static test client. */
    readonly clientSecret = "client-secret";
    /** The requests it received, as method, path and form or JSON body. */
    readonly requests: {
        readonly path: string;
        readonly body: Readonly<Record<string, string>>;
    }[] = [];
    /** The tokens revoked so far. */
    readonly revoked: string[] = [];
    /** The authorization codes issued and not yet used, with their PKCE challenge and redirect. */
    readonly #codes = new Map<
        string,
        { readonly challenge: string; readonly redirectUri: string }
    >();
    /** The refresh tokens that are current. */
    readonly #refreshTokens = new Set<string>();
    /** The device codes, with how the server answers their next poll (RFC 8628 3.5). */
    readonly #devices = new Map<string, { readonly userCode: string; answer: DeviceAnswer }>();
    /** The account that people sign in with, absent while the server does not say. */
    account?: { readonly sub: string; readonly email: string };
    /** The statuses the token endpoint fails its next requests with, in turn. */
    readonly #failures: number[] = [];
    /** The tokens issued so far, numbering the next. */
    #issued = 0;
    /** Answer requests to other origins, such as an installation issuer's API. */
    other: Fetch = async () => new Response(null, { status: 404 });
    /** The effects checking the codes' challenges and drawing the issued codes. */
    readonly #environment: Pick<Environment, "clock" | "crypto" | "random">;

    /** Serve the test client's grants in an environment. */
    constructor(environment: Pick<Environment, "clock" | "crypto" | "random">) {
        this.#environment = environment;
    }

    /** Answer a request to the server or the protected resource's metadata. */
    readonly fetch = async (request: Request): Promise<Response> => {
        // hand requests to other origins on
        const url = new URL(request.url);
        if (url.origin !== ISSUER && url.origin !== new URL(RESOURCE).origin) {
            return this.other(request);
        }

        // read the path and a form body
        const content = request.body === null ? "" : await request.text();
        const body = Object.fromEntries(
            new URLSearchParams(content.startsWith("{") ? "" : content),
        );
        this.requests.push({ path: `${url.origin}${url.pathname}`, body });

        // answer metadata, registration, device authorization, tokens and revocation
        const path = `${url.origin}${url.pathname}`;
        if (path === "https://mcp.test/.well-known/oauth-protected-resource/mcp") {
            return Response.json({ resource: RESOURCE, authorization_servers: [ISSUER] });
        } else if (path === `${ISSUER}/.well-known/oauth-authorization-server`) {
            return Response.json({
                issuer: ISSUER,
                ...TestAuthorizationServer.endpoints(),
                authorization_response_iss_parameter_supported: true,
            });
        } else if (path === `${ISSUER}/register`) {
            return Response.json({
                client_id: `dynamic-${Uuid.v7(this.#environment)}`,
                token_endpoint_auth_method: "none",
            });
        } else if (path === `${ISSUER}/device`) {
            const deviceCode = `device-${Uuid.v7(this.#environment)}`;
            const userCode = `USER-${this.#devices.size + 1}`;
            this.#devices.set(deviceCode, { userCode, answer: "authorization_pending" });

            return Response.json({
                device_code: deviceCode,
                user_code: userCode,
                verification_uri: `${ISSUER}/activate`,
                interval: 1,
            });
        } else if (path === `${ISSUER}/revoke`) {
            this.revoked.push(String(body["token"]));

            return new Response(null, { status: 200 });
        }

        return this.#token(request, body);
    };

    /** The server's endpoints as its metadata lists them (RFC 8414 2). */
    static endpoints() {
        return {
            authorization_endpoint: `${ISSUER}/authorize`,
            token_endpoint: `${ISSUER}/token`,
            revocation_endpoint: `${ISSUER}/revoke`,
            device_authorization_endpoint: `${ISSUER}/device`,
            registration_endpoint: `${ISSUER}/register`,
        };
    }

    /** Approve an authorization page as a person does, answering the redirect's parameters. */
    async approve(page: string): Promise<Record<string, string>> {
        // issue a code bound to the page's challenge and redirect
        const url = new URL(page);
        const code = `code-${Uuid.v7(this.#environment)}`;
        this.#codes.set(code, {
            challenge: String(url.searchParams.get("code_challenge")),
            redirectUri: String(url.searchParams.get("redirect_uri")),
        });

        return { code, state: String(url.searchParams.get("state")), iss: ISSUER };
    }

    /** Approve a device authorization by user code, as a person does on the verification page. */
    approveDevice(userCode: string): void {
        this.answerDevice(userCode, "approved");
    }

    /** Answer a device authorization's next poll as a person or the server decided. */
    answerDevice(userCode: string, answer: DeviceAnswer): void {
        for (const device of this.#devices.values()) {
            if (device.userCode === userCode) {
                device.answer = answer;
            }
        }
    }

    /** Revoke every refresh token, as a person revoking the grant at the provider does. */
    revoke(): void {
        this.#refreshTokens.clear();
    }

    /** Fail the token endpoint's next requests with some server failure statuses, in turn. */
    failTokens(statuses: readonly number[]): void {
        this.#failures.push(...statuses);
    }

    /** Answer the token endpoint for a grant. */
    async #token(request: Request, body: Readonly<Record<string, string>>): Promise<Response> {
        // fail as scripted
        const failure = this.#failures.shift();
        if (failure !== undefined) {
            return new Response(null, { status: failure });
        }

        // refuse a confidential client presenting another secret
        const basic = request.headers.get("authorization");
        if (basic !== null && basic !== `Basic ${btoa(`static-client:${this.clientSecret}`)}`) {
            return TestAuthorizationServer.#error("invalid_client");
        }

        // read the grant
        const grant = body["grant_type"];

        // check the code against its challenge and redirect
        if (grant === "authorization_code") {
            const code = this.#codes.get(String(body["code"]));
            this.#codes.delete(String(body["code"]));
            const challenge = await Pkce.challenge(
                String(body["code_verifier"]),
                this.#environment.crypto,
            );
            if (
                code === undefined ||
                code.challenge !== challenge ||
                code.redirectUri !== body["redirect_uri"]
            ) {
                return TestAuthorizationServer.#error("invalid_grant");
            }
        }
        // spend the refresh token
        else if (grant === "refresh_token") {
            if (!this.#refreshTokens.delete(String(body["refresh_token"]))) {
                return TestAuthorizationServer.#error("invalid_grant");
            }
        }
        // answer a slow-down once, then pending again, and any other refusal until approved
        else if (grant === "urn:ietf:params:oauth:grant-type:device_code") {
            const device = this.#devices.get(String(body["device_code"]));
            if (device === undefined) {
                return TestAuthorizationServer.#error("invalid_grant");
            } else if (device.answer !== "approved") {
                const { answer } = device;
                device.answer = answer === "slow_down" ? "authorization_pending" : answer;

                return TestAuthorizationServer.#error(answer);
            }
            this.#devices.delete(String(body["device_code"]));
        }

        // issue a numbered access token with a refresh token for a person's grant
        this.#issued += 1;
        const isPersonal =
            grant === "authorization_code" ||
            grant === "refresh_token" ||
            grant?.endsWith("device_code") === true;
        const refreshToken = isPersonal ? `refresh-${this.#issued}` : undefined;
        if (refreshToken !== undefined) {
            this.#refreshTokens.add(refreshToken);
        }

        return Response.json({
            access_token: `access-${this.#issued}`,
            token_type: "bearer",
            expires_in: TOKEN_SECONDS,
            ...(refreshToken === undefined ? {} : { refresh_token: refreshToken }),
            ...(this.account === undefined
                ? {}
                : {
                      id_token: TestAuthorizationServer.#identify(
                          this.account,
                          body["client_id"] ?? "static-client",
                      ),
                  }),
        });
    }

    /** Write an ID token for a client, which nobody checks the signature of. */
    static #identify(
        person: { readonly sub: string; readonly email: string },
        client: string,
    ): string {
        const claims = JSON.stringify({ iss: ISSUER, aud: client, ...person });
        const payload = new TextEncoder()
            .encode(claims)
            .toBase64({ alphabet: "base64url", omitPadding: true });

        return `header.${payload}.signature`;
    }

    /** Answer an OAuth error (RFC 6749 5.2). */
    static #error(error: string): Response {
        return Response.json({ error }, { status: 400 });
    }
}

/** What a fixture opens with. */
export interface ConnectionFixtureOptions {
    /** The issuer the fixture serves as an issuing installation in its serving space. */
    readonly issuer?: typeof testIssuer;
    /** The tables of packages sharing the database, which read the connections as replicas. */
    readonly tables?: readonly Table[];
    /** The primary of other scopes' integrations and the space replicating them, as a space has. */
    readonly primary?: {
        /** Connect to the primary of a scope's integrations, signed as a subject. */
        readonly connect: (scope: string, signer?: Subject) => ObjectConnection;
        /** The space replicating the primary's integrations. */
        readonly space: string;
        /** The account enclosing the space, where its primary placed it. */
        readonly enclosing: ObjectReference;
    };
    /** The tables that sharing packages replicate, such as an installation's integrations. */
    readonly replicated?: readonly Table[];
    /** The simulated world the test's kits share, its own paused at a fixed start by default. */
    readonly simulation?: Simulation;
}

/** Connections served over a database with a scope, owner, vault and test server. */
export class TestConnection {
    /** The database. */
    readonly database: DatabaseConnection;
    /** The object store with the connections. */
    readonly objects: ObjectStore;
    /** The store of the serving space's issuing installation, absent without an issuer. */
    readonly issuing: ObjectStore | undefined;
    /** The connections' tokens. */
    readonly tokens: ConnectionCredential;
    /** The authorization server. */
    readonly server: TestAuthorizationServer;
    /** The scope the connections live in. */
    readonly scope: ObjectReference;
    /** The vault in the scope. */
    readonly vaultReference: ObjectReference;
    /** The connections served in process to clients sending their principal. */
    readonly http: Server;
    /** The servers' sockets, kept in process. */
    readonly sockets: ObjectConnectionHost;
    /** The simulated world the connections run in, which drives their calls. */
    readonly simulation: Simulation;
    /** The world the connections run in, as their node of the simulation. */
    readonly environment: Environment;
    /** Close the database. */
    readonly #close: () => Promise<void>;

    /** Take the open connections. */
    private constructor(
        fields: Omit<
            TestConnection,
            | "close"
            | "context"
            | "control"
            | "connections"
            | "dump"
            | "follow"
            | "primary"
            | "createIssuer"
            | "as"
            | "connect"
            | "bind"
            | "lease"
            | "addOwner"
            | "bindAndLease"
            | "place"
            | "secrets"
            | "staticIntegration"
        > & { readonly close: () => Promise<void> },
    ) {
        // take the store, its vault, server and scope
        this.database = fields.database;
        this.objects = fields.objects;
        this.issuing = fields.issuing;
        this.tokens = fields.tokens;
        this.server = fields.server;
        this.scope = fields.scope;
        this.vaultReference = fields.vaultReference;
        this.http = fields.http;
        this.sockets = fields.sockets;
        this.simulation = fields.simulation;
        this.environment = fields.environment;
        this.#close = fields.close;
    }

    /** Serve connections over a fresh database. */
    static async open(options: ConnectionFixtureOptions = {}): Promise<TestConnection> {
        // take the test's world, else open one paused at a fixed start, and serve driven through it
        const simulation =
            options.simulation ?? testSimulation({ seed: WORLD_SEED, start: WORLD_START });

        return TestConnection.#open(options, simulation);
    }

    /** Serve connections over a fresh database in a world. */
    static async #open(
        options: ConnectionFixtureOptions,
        simulation: Simulation,
    ): Promise<TestConnection> {
        // take the world's node, the database and the authorization server
        const environment = simulation.environment(WORLD_NODE);
        const storage = await TestDatabase.create(TestConnection.#declare(options), {
            environment,
            isMigrated: true,
        });
        const { database } = storage;
        const server = new TestAuthorizationServer(environment);
        const sockets = new ObjectConnectionHost(environment.telemetry);
        const primary = options.primary;
        const scope = await TestConnection.#scope(database, primary, environment);
        // serve the issuing package beside the fixture when it has one
        const events = await testEvents(database, environment);
        const issuingObjects =
            options.issuer === undefined
                ? undefined
                : await TestConnection.#issuingObjects(
                      database,
                      options.issuer,
                      scope,
                      events,
                      environment,
                  );
        const issuing =
            issuingObjects === undefined || options.issuer === undefined
                ? undefined
                : TestConnection.#serve(
                      issuingObjects,
                      TestConnection.#issuing(options.issuer),
                      sockets,
                  );

        // reach the served issuer as the connection installation, and other installations at the primary
        const consumer = TestConnection.#installation(scope);
        const issuer = Egress.address(ISSUER_NAME, consumer.scope);
        const vaultReference = await TestConnection.#vault(database, scope, consumer, environment);
        const context = await testServerContext(
            PackageVersion.of(connectionPackage),
            TestConnection.#principal(scope).id,
            environment,
        );
        const reports = new IntegrationWebhookServer(context);
        const tokens = new ConnectionCredential({
            environment,
            reports,
            consumer,
            space: TestConnection.#principal(scope),
            vault: vaultReference,
            fetch: server.fetch,
            connect: (address, packageId) => {
                // connect to the primary, as the connection installation
                const enclosing = primary?.enclosing.id;
                const home = enclosing === undefined ? undefined : Account.home(enclosing);
                if (
                    primary !== undefined &&
                    home !== undefined &&
                    address === Egress.address(CONNECTION_INSTALLATION, home)
                ) {
                    return primary.connect(primary.enclosing.id, consumer);
                }

                // connect to the served issuer
                if (address !== issuer || packageId !== ISSUING.id) {
                    return TestConnection.#unreached(address);
                }
                const served = present(issuing, "the issuing package's server");

                return ObjectConnection.open({
                    url: ObjectConnection.url(`${ORIGIN}${PackageMount.path(ISSUING.id)}`),
                    authorize: TestConnection.#bearer(consumer),
                    network: sockets.network((request) =>
                        TestConnection.#sent(served, request, consumer, ISSUING.id),
                    ),
                    environment,
                });
            },
        });

        // serve the connections, the vaults, and the integrations at their primary
        const objects = await TestConnection.#objects(
            database,
            tokens,
            reports,
            options,
            scope,
            events,
            environment,
        );
        const http = TestConnection.#serve(objects, connectionPackage, sockets);

        return new TestConnection({
            database,
            objects,
            issuing: issuingObjects,
            tokens,
            server,
            scope,
            vaultReference,
            http,
            sockets,
            simulation,
            environment,
            close: async () => {
                // stop serving, then close the database
                await issuing?.close();
                await http.close();
                await storage.close();
            },
        });
    }

    /** Create a vault in a scope, which an installation writes to. */
    static async #vault(
        database: DatabaseConnection,
        scope: ObjectReference,
        consumer: Subject,
        environment: Environment,
    ): Promise<ObjectReference> {
        // record the vault
        const id = vault.generateId(environment);
        const now = environment.clock.now();
        await database.transaction(
            async (transaction) =>
                await transaction.insert(vault.table).values(
                    Table.completeRow(
                        vault.table,
                        Table.values(vault.table, {
                            id,
                            scope: scope.id,
                            owner: principal.space.reference(Scope.universe.id, scope.id),
                            name: "credentials",
                            definitionPackageId: vault.package.id,
                            definitionVersion: vault.package.version,
                            definitionName: "credentials",
                            spec: {},
                            createdAt: now,
                            updatedAt: now,
                        }),
                    ),
                ),
        );

        // let the installation write to it
        const reference = vault.reference(scope.id, id);
        await new TestAccess(database, environment).relate({
            id: Identifier.create("relationship", environment),
            object: reference,
            role: Role.EDITOR.id,
            subject: consumer,
            createdAt: now,
            expiresAt: null,
        });

        return reference;
    }

    /** Declare the database: connections, and integrations at the primary or replicated. */
    static #declare(options: ConnectionFixtureOptions) {
        // store the integrations at their primary, or replicate them as a space
        const isPrimary = options.primary === undefined;
        const replicated = [
            ...(isPrimary ? [] : integrationTables),
            ...SPACE_REPLICATED,
            ...(options.replicated ?? []),
        ];
        const tables = tablesOf({
            packages: [objectPackage],
            follows: [],
            tables: [
                ...connectionTables,
                ...vaultTables,
                placementTable,
                ...(isPrimary ? integrationTables : []),
                ...(options.issuer === undefined ? [] : options.issuer.tables),
                ...(options.tables ?? []),
            ],
        }).tables;

        return defineDatabase({
            name: "connection",
            tables: tables.filter((table) => !replicated.includes(table)),
            replicated,
        });
    }

    /** Serve connections and vaults, and integrations at their primary, else their replicas. */
    static async #objects(
        database: DatabaseConnection,
        tokens: ConnectionCredential,
        reports: IntegrationWebhookServer,
        options: ConnectionFixtureOptions,
        scope: ObjectReference,
        events: EventStore,
        environment: Environment,
    ): Promise<ObjectStore> {
        // read the space's primary
        const { primary } = options;

        // serve the connections as the space's connection installation, and the vaults as the scope's own
        const serving = TestConnection.#principal(scope);
        const installed = {
            ...(await testServerContext(
                PackageVersion.of(connectionPackage),
                serving.id,
                environment,
            )),
            installation: INSTALLATION,
        };

        // primary the account's integrations at the universe, where an account's inside lives, else serve the space
        return new ObjectStore({
            environment,
            principal: serving,
            ...(primary === undefined ? { partitions: [Scope.universe.id] } : {}),
            servers: [
                {
                    kind: "installation",
                    implementation: defineServer(connectionPackage, {
                        mounts: { webhooks: reports.fetch },
                        objects: {
                            receiver: receiverServer(tokens),
                            watch: watchServer(tokens),
                            connection: connectionServer(tokens),
                            loan: loanServer(tokens),
                            ...(primary === undefined
                                ? { integration: integrationServer(tokens) }
                                : {}),
                        },
                        ...(primary === undefined
                            ? {}
                            : { follows: [integration], shapes: [Connection.shape()] }),
                    }),
                    server: installed,
                },
                testLocal(
                    defineServer(vaultPackage, {
                        objects: {
                            vault: vaultServer,
                            secret: secretServer,
                            version: secretVersionServer,
                        },
                    }),
                ),
            ],
            policies: [account, space, placement],
            callKey: testCallKey,
            events,
            origin: { package: PackageVersion.of(connectionPackage) },
            // store the chain above the serving space, which lives in the account, as its placed primary does
            chain: async () => ({
                kind: "home",
                parent: account.is(scope) ? scope.id : scope.scope,
            }),
            ...(primary === undefined
                ? {}
                : {
                      publisher: (followed: string) => primary.connect(followed),
                  }),
        });
    }

    /** Serve an issuer as the serving space's issuing installation, a store of the space. */
    static async #issuingObjects(
        database: DatabaseConnection,
        issuer: ObjectType,
        scope: ObjectReference,
        events: EventStore,
        environment: Environment,
    ): Promise<ObjectStore> {
        const serving = TestConnection.#principal(scope);
        const issuing = {
            ...(await testServerContext(PackageVersion.of(ISSUING), serving.id, environment)),
            installation: ISSUER_INSTALLATION,
        };

        return new ObjectStore({
            environment,
            principal: principal.installation.reference(serving.id, ISSUER_INSTALLATION),
            servers: [
                {
                    kind: "installation",
                    implementation: defineServer(TestConnection.#issuing(issuer), {}),
                    server: issuing,
                },
            ],
            policies: [account, space, placement],
            callKey: testCallKey,
            events,
            origin: { package: ISSUING },
            chain: async () => ({ kind: "home", parent: serving.scope }),
        });
    }

    /** Answer clients sending their principal, the test running the controllers. */
    static #serve(objects: ObjectStore, handle: Package, sockets: ObjectConnectionHost): Server {
        const server = Server.start({
            environment: objects.environment,
            ...objects.package(handle),
            sockets: sockets.sockets,
            drainTimeout: 1000,
            health: new Health("connection", objects.environment.telemetry),
            resources: new ResourceContext(),
            authorizeMachine: async () => {},
            authenticate: async (request) =>
                TestConnection.#authenticate(request, handle.id, objects.clock.now()),
        });
        sockets.serve(handle.id, server);

        return server;
    }

    /** Declare the issuing package's handle with its issuer type. */
    static #issuing(issuer: ObjectType) {
        return Package.of(ISSUING, { objects: [issuer] });
    }

    /** Store the primary's account, or a space in an account, with their rows. */
    static async #scope(
        database: DatabaseConnection,
        primary: ConnectionFixtureOptions["primary"],
        environment: Environment,
    ): Promise<ObjectReference> {
        // store the owner's account with its row: the primary's own scope, or the one a space lives in
        const owner = principal.user.reference(Scope.universe.id, OWNER);
        const access = new TestAccess(database, environment);
        const enclosing = primary?.enclosing;
        const holder =
            enclosing ?? account.reference(OWNER, Identifier.create("account", environment));
        await access.replicateScope(owner, principal.user);
        await access.replicateScope(holder, account.policy);
        await database.transaction(
            async (transaction) =>
                await transaction.insert(account.table).values({
                    id: schema.identifier("account").parse(holder.id),
                    scope: OWNER,
                    handle: "owner",
                    name: "Owner",
                    regionScope: Scope.universe.id,
                    regionId: Identifier.create("region", environment),
                    kind: "personal",
                    createdAt: 0,
                    updatedAt: 0,
                }),
        );

        // store the primary's account as its scope, or a space in the account, with the serving space's row
        const isPrimary = primary === undefined;
        const scope = isPrimary ? holder : space.reference(holder.id, primary.space);
        const serving = space.reference(holder.id, TestConnection.#principal(scope).id);
        await access.replicateScope(serving, space.policy);
        await database.transaction(
            async (transaction) =>
                await transaction.insert(space.table).values({
                    id: schema.identifier("space").parse(serving.id),
                    scope: schema.identifier("account").parse(holder.id),
                    name: isPrimary ? "home" : "connections",
                    title: isPrimary ? "home" : "connections",
                    installations: INSTALLATIONS,
                    createdAt: 0,
                    updatedAt: 0,
                }),
        );

        // bind the primary's owners here, and receive a placed space's from its primary's replica
        if (isPrimary) {
            await TestConnection.#bindOwners(database, scope, environment);
        }

        return scope;
    }

    /** Let subjects own a scope, the person and its space by default. */
    static async #bindOwners(
        database: DatabaseConnection,
        scope: ObjectReference,
        environment: Environment,
        subjects = [
            principal.user.reference(Scope.universe.id, OWNER),
            TestConnection.#principal(scope),
        ],
    ): Promise<void> {
        // find the partition of the scope, then bind the subjects
        const now = environment.clock.now();
        const [container] = await Scope.read(database.snapshot(), [scope.scope]);
        const partition =
            scope.scope === Scope.universe.id ? Scope.universe.id : container?.partition;
        const access = new TestAccess(database, environment, partition);
        for (const subject of subjects) {
            await access.bindOwner(scope, subject, now);
        }
    }

    /** Read the connection installation serving a scope's connections, in its serving space. */
    static #installation(scope: ObjectReference): Subject {
        return principal.installation.reference(TestConnection.#principal(scope).id, INSTALLATION);
    }

    /** Refuse calling another space from a primary, which stores its own integrations. */
    static #unreached(address: string): never {
        throw new TypeError(`a primary calls no other connections, not '${address}'`);
    }

    /** Read the space serving a scope: an account's primary, or the space itself. */
    static #principal(scope: ObjectReference): Subject {
        const id = account.is(scope) ? Account.home(scope.id) : scope.id;

        return principal.space.reference(Scope.universe.id, id);
    }

    /** Place a space in the fixture's account, answering the account. */
    async place(spaceId: string): Promise<ObjectReference> {
        // place the space, and store its row and scope in the account as the directory replica does
        const id = schema.identifier("space").parse(spaceId);
        const accountId = schema.identifier("account").parse(this.scope.id);
        await this.database.transaction(
            async (transaction) =>
                await transaction.insert(placementTable).values({ id, scope: accountId }),
        );
        const placed = space.reference(accountId, id);
        await new TestAccess(this.database, this.environment).replicateScope(placed, space.policy);
        await this.database.transaction(
            async (transaction) =>
                await transaction.insert(space.table).values({
                    id,
                    scope: accountId,
                    name: "connections",
                    title: "connections",
                    installations: INSTALLATIONS,
                    createdAt: 0,
                    updatedAt: 0,
                }),
        );

        // bind its owners where its row lives
        await TestConnection.#bindOwners(this.database, placed, this.environment);

        return this.scope;
    }

    /** Close the database. */
    close(): Promise<void> {
        return this.#close();
    }

    /** Let another person own the scope. */
    async addOwner(person: Identifier<"user">): Promise<void> {
        // bind the person as another owner
        const subject = principal.user.reference(Scope.universe.id, person);
        await TestConnection.#bindOwners(this.database, this.scope, this.environment, [subject]);
    }

    /** Build the context of a person calling in a session, the owner by default. */
    context(session = "session-one", person = OWNER): RequestContext {
        const subject = principal.user.reference(Scope.universe.id, person);
        const now = this.environment.clock.now();

        return new RequestContext(new Request("https://test.local"), {
            environment: this.environment,
            audience: connectionPackage.id,
            scope: this.scope.id,
            authentication: {
                caller: Caller.of(subject),
                credential: {
                    kind: "session",
                    id: session,
                    audience: connectionPackage.id,
                    verifiedAt: now,
                    expiresAt: now + TOKEN_LIFETIME_MILLISECONDS,
                },
            },
            resources: new ResourceContext(),
        });
    }

    /** Connect to these connections as the primary of every scope's integrations. */
    primary(spaceId: string): Pick<NonNullable<ConnectionFixtureOptions["primary"]>, "connect"> {
        return {
            connect: (scope, signer) =>
                this.connect(
                    signer ?? principal.space.reference(Scope.universe.id, spaceId),
                    scope,
                ),
        };
    }

    /** Connect to the connections as a subject sending its principal in the bearer. */
    as(subject: Subject): ObjectClient<ObjectsOf<typeof connectionPackage>> {
        return ObjectCollection.http(
            connectionPackage,
            {
                url: ORIGIN,
                headers: { authorization: TestBearer.header(subject) },
                fetch: (request: Request) => this.http.fetch(request),
            },
            this.environment,
        );
    }

    /** Connect to the connections' store as a subject sending its principal in the bearer. */
    connect(subject: Subject, scope: string): ObjectConnection {
        return ObjectConnection.open({
            scope,
            url: ObjectConnection.url(ORIGIN),
            authorize: TestConnection.#bearer(subject),
            network: this.sockets.network(async (request) =>
                this.http.fetch(await TestConnection.#bearer(subject)(request)),
            ),
            signing: (signer) => TestConnection.#bearer(signer.subject),
            environment: this.environment,
        });
    }

    /** Send a subject's principal in each request's bearer, as the fixture authenticates it. */
    static #bearer(subject: Subject): (request: Request) => Promise<Request> {
        return async (request) => {
            const headers = new Headers(request.headers);
            headers.set("authorization", TestBearer.header(subject));

            return new Request(request, { headers });
        };
    }

    /** Send a request to the mounted connections with a subject's principal in the bearer. */
    static #sent(
        http: Server,
        request: Request,
        subject: Subject,
        packageId: PackageId = connectionPackage.id,
    ): Promise<Response> {
        // route the package's mount as the gateway does
        const mount = PackageMount.of(request);
        if (mount?.packageId !== packageId) {
            throw new TypeError(`connections at '${request.url}' not found`);
        }

        // send the request below the mount with the subject's bearer
        const headers = new Headers(mount.request.headers);
        headers.set("authorization", TestBearer.header(subject));

        return http.fetch(new Request(mount.request, { headers }));
    }

    /** Declare an installation bound to exactly some connections, as the stack's binder does. */
    async bind(scope: string, consumer: Subject, ids: readonly string[]): Promise<void> {
        const owner = AccessContext.of(
            Caller.of(principal.user.reference(Scope.universe.id, OWNER)),
            this.environment.clock.now(),
        );
        await this.objects.mutate(owner, {
            id: RequestId.create(this.environment),
            calls: [
                connection.call("bind", { scope, consumer, packageId: ISSUING.id, ids: [...ids] }),
            ],
        });
    }

    /** Bind a connection to an installation of its serving space, then lease it to a request. */
    async bindAndLease(reference: ObjectReference, request: Request) {
        // bind the consuming installation, then lease as it
        const consumer = principal.installation.reference(
            TestConnection.#principal(this.scope).id,
            "installation-01996ab0-0000-7000-8000-0000000000b3",
        );
        await this.bind(reference.scope, consumer, [reference.id]);

        return this.lease(reference, request, consumer);
    }

    /** Lease a connection as a consumer bound to it, applying its credential to a request. */
    lease(reference: ObjectReference, request: Request, consumer: Subject) {
        return ConnectionRequest.lease(
            this.as(consumer),
            reference,
            request,
            this.environment.clock.now(),
            this.environment.crypto,
        );
    }

    /** Run the controllers once at the earliest due time, answering each connection's next one. */
    async control(): Promise<(number | null)[]> {
        // move the world to the earliest due time ahead while no connection is due
        const { database } = this.objects;
        const rows = await database.select().from(connection.table);
        const now = this.environment.clock.now();
        const isDue = rows.some(
            (row) => row.deletedAt !== null || (row.renewAt !== null && row.renewAt <= now),
        );
        const ahead = rows.flatMap((row) =>
            row.renewAt !== null && row.renewAt > now ? [row.renewAt] : [],
        );
        if (!isDue && ahead.length > 0) {
            await this.simulation.jump(Math.min(...ahead));
        }

        // run the package's controllers until they idle
        const loop = new ControlLoop(database, this.objects.control());
        const tasks = new TaskGroup();
        tasks.run((signal) => loop.run(signal));
        await loop.idle();
        await tasks.close();

        // read each connection's next due time, none for a removed one
        const after = await database.select().from(connection.table);

        return rows.map((row) => after.find((each) => each.id === row.id)?.renewAt ?? null);
    }

    /** Follow the store's replicas in a control loop until the test ends. */
    follow(): void {
        // run the store's replica syncing
        const loop = new ControlLoop(this.database, [this.objects.syncing()]);
        const tasks = new TaskGroup();
        tasks.run((signal) => loop.run(signal));
        onTestFinished(async () => {
            await tasks.close();
        });
    }

    /** Read every row of the package's tables, the calls included, by table. */
    async dump(): Promise<Readonly<Record<string, unknown[]>>> {
        const rows: Record<string, unknown[]> = {};
        for (const table of tablesOf({
            packages: [objectPackage],
            follows: [],
            tables: [...connectionTables, ...integrationTables],
        }).tables) {
            // read each table's rows or log changes
            rows[table[TABLE].name] =
                table[TABLE].storage === "table"
                    ? await this.database.select().from(table)
                    : await this.#changes(table);
        }

        return rows;
    }

    /** Read every change of a log-only table. */
    async #changes(table: Table): Promise<unknown[]> {
        const { log } = this.database;
        const { sequence } = await log.position();

        return await log.range({ tables: [table], after: 0 }, sequence);
    }

    /** Read the live secret values of the fixture's vault, as their bound consumer. */
    async secrets(): Promise<string[]> {
        // read every secret of the vault by its owner, in the order it was stored
        const rows = await this.database
            .select({ name: secret.table.name })
            .from(secret.table)
            .where(
                eq(secret.table.parentId, schema.identifier("vault").parse(this.vaultReference.id)),
            )
            .orderBy(secret.table.createdAt);
        const values: string[] = [];
        for (const row of rows) {
            const value = await this.tokens.readSecret(Runner.of(this.objects), row.name);
            values.push(present(value, `the value of secret ${row.name}`));
        }

        return values;
    }

    /** Read the connections as their table stores them. */
    connections() {
        return this.database.select().from(connection.table);
    }

    /** Register the test server's static confidential client, public or not, returning it. */
    async staticIntegration(
        options: { readonly isPublic?: boolean } = {},
    ): Promise<ObjectReference> {
        const created = await this.objects
            .mutate(this.context().access(), {
                id: RequestId.create(this.environment),
                calls: [
                    integration.call("create", {
                        scope: this.scope.id,
                        title: "Items",
                        issuer: { kind: "server", url: ISSUER },
                        endpoints: {
                            authorization: `${ISSUER}/authorize`,
                            token: `${ISSUER}/token`,
                            revocation: `${ISSUER}/revoke`,
                            deviceAuthorization: `${ISSUER}/device`,
                            isIssuerReturned: true,
                        },
                        clientId: "static-client",
                        authentication: "client_secret_basic",
                        redirectUris: [
                            "https://app.test/callback",
                            "http://localhost:4100/connect",
                        ],
                        secret: this.server.clientSecret,
                        isPublic: options.isPublic ?? false,
                    }),
                ],
            })
            .then(([written]) => written);

        return integration.reference(this.scope.id, created.id);
    }

    /** Create the served issuer in the serving space, its consumer the connection installation. */
    async createIssuer(): Promise<Extract<IntegrationIssuer, { readonly kind: "installation" }>> {
        // create the issuer as the serving space
        const serving = TestConnection.#principal(this.scope);
        const issuing = present(this.issuing, "the fixture's issuing installation");
        const [created] = await issuing.mutate(
            AccessContext.of(Caller.of(serving), this.environment.clock.now()),
            {
                id: RequestId.create(this.environment),
                calls: [testIssuer.call("create", testIssuer.in(serving.id))],
            },
        );
        const reference = testIssuer.reference(serving.id, present(created, "the issuer").id);

        // let the connection installation call it
        const consumer = TestConnection.#installation(this.scope);
        await new TestAccess(this.database, this.environment).replicateRelationship(
            reference,
            "consumer",
            consumer,
        );

        return {
            kind: "installation",
            package: ISSUING,
            name: ISSUER_NAME,
            issuer: reference,
        };
    }

    /** Authenticate a request to a package as the principal in its bearer token, at a time. */
    static #authenticate(request: Request, audience: PackageId, now: number): Authentication {
        const subject = TestBearer.subject(request);

        return TestBearer.authenticate(subject, audience, now);
    }
}
