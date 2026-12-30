import { join } from "node:path";
import { AccessContext, AccessError, type Authentication } from "@destack/access";
import { Placement } from "@destack/account/object";
import type { Bucket } from "@destack/bucket";
import { BucketBlobStorage } from "@destack/bucket/blob";
import { LocalBlobStorage } from "@destack/bucket/file";
import { connectPostgres } from "@destack/db/postgres";
import { LocalKeyring } from "@destack/identity";
import { type HostListening, serveProcess } from "@destack/object/workload";
import type { ProviderClients } from "@destack/account/better-auth";
import { type TokenVerifier } from "@destack/access/token";
import { McpServer } from "@destack/mcp";
import { MCP_PATH, MCP_READONLY_PATH, StreamableHttp } from "@destack/mcp/http";
import {
    InstallationOrigin,
    SpaceOrigin,
    ObjectPermalink,
    SpaceAddress,
    type UniverseLink,
    UniverseOrigin,
} from "@destack/account/address";
import { ApprovalRequestEndpoint } from "./approval.ts";
import { SuppressionEndpoint } from "./suppression.ts";
import { UniverseMcpBackend } from "./mcp.ts";
import { Directory, Issuer, Session } from "@destack/account/client";
import { defineDatabase, defineTable, eq, type SelectRecord, sql, text } from "@destack/db";
import {
    type Alarm,
    BlobStore,
    type DatabaseConnection,
    type Snapshot,
    Transaction,
} from "@destack/db/database";
import type { BlobStorage } from "@destack/resource";
import {
    AccountAuthentication,
    BetterAuthAuthenticator,
    type BetterAuthAuthenticatorOptions,
} from "@destack/account/better-auth";
import { IdentityKeystore, IdentityRegistry } from "@destack/account/identity";
import { type AccountMail, OAuthError } from "@destack/account/authentication";
import { PAGE_LOAD_HEADERS } from "@destack/account/oauth";
import { Bookmark } from "@destack/object/client";
import { account, Account, claim, HOME_INSTALLATION, Region, space } from "@destack/account/object";
import { Entitlement } from "@destack/finance/object";
import type { EntitlementUse } from "@destack/account/server";
import registryPackage from "@destack/registry/package";
import { channel, packageObject, Release, release, repository } from "@destack/registry/object";
import { Claim, claimTable, favorite, review } from "@destack/object";
import { RegistryError } from "@destack/registry/error";
import { RemoteBuildStore } from "@destack/build/store";
import { NPM_PREFIX_HEADER } from "@destack/registry/npm";
import type { BuildLayer, BuildReader } from "@destack/package/manifest";
import accountPackage from "@destack/account/package";
import { ACCESS_TOKEN_TYPE } from "@destack/account/oauth";
import { serveAccount, DnsOverHttps, Platform } from "@destack/account/server";
import { DatabasePersonalKeyring, EventStore } from "@destack/event/store";
import type { Keyring } from "@destack/identity";
import {
    call,
    CallError,
    CallKey,
    type Fetch,
    LATEST_CHANNEL,
    PackageMount,
    ReleaseSource,
    Shape,
    tablesOf,
} from "@destack/object";
import { ObjectConnectionHost, Health, Server } from "@destack/object/server";
import objectServer, {
    defineServer,
    ObjectStore,
    type PackageSource,
} from "@destack/object/server";
import { PackageVersion, PackageId, PackageRelease } from "@destack/package";
import { ResourceContext } from "@destack/resource/context";
import { Digest, Identifier, present, schema } from "@destack/schema";
import { type ObjectReference, type Publisher, Scope } from "@destack/sync";
import { serveSetting } from "@destack/setting/server";
import settingPackage from "@destack/setting/package";
import objectPackage from "@destack/object/package";
import universePackage from "../package.ts";
import { UniverseDefinition } from "./definition.ts";
import { UniverseError } from "../error/error.ts";
import { Failure } from "@destack/error";
import { FailurePage } from "@destack/view/static/failure";
import { ViewError } from "@destack/view/error";
import destackSchema from "@destack/package/schemas/destack.json" with { type: "json" };
import { Bearer } from "@destack/access/token";
import {
    BasicCredential,
    copyRequest,
    type Environment,
    Forwarded,
    type ServerTls,
} from "@destack/environment";

/** The internal header carrying the verified visitor address into authentication. */
const CLIENT_ADDRESS_HEADER = "x-destack-client-ip";

/** Seconds browsers cache CORS preflight answers for Home pages calling the universe (24 h). */
const CORS_MAX_AGE_SECONDS = 86_400;

/** The schema the universe's tables live in, PostgreSQL's default. */
export const UNIVERSE_SCHEMA = "public";

/** The longest drain on shutdown, in milliseconds. */
const DRAIN_MILLISECONDS = 5000;

/** The first HTTP status of an error, RFC 9110 section 15.5. */
const ERROR_STATUS = 400;

/** The realm a repository link challenges git clients for. */
const REALM = "destack";

/** The status of a request without valid credentials (RFC 9110 15.5.2). */
const UNAUTHORIZED_STATUS = 401;

/** The headers git and npm clients send that a home reads: content, ranges, caches and protocol. */
const REQUEST_HEADERS = [
    "accept",
    "accept-encoding",
    "content-encoding",
    "content-length",
    "content-type",
    "git-protocol",
    "if-modified-since",
    "if-none-match",
    "range",
    "user-agent",
];

/** The headers that describe a request's body. */
const BODY_HEADERS = ["content-encoding", "content-length", "content-type"];

/** The headers of a home's answer that git and npm clients read: content, ranges and caches. */
const RESPONSE_HEADERS = [
    "accept-ranges",
    "cache-control",
    "content-encoding",
    "content-range",
    "content-type",
    "etag",
    "expires",
    "last-modified",
    "retry-after",
    "vary",
];

/** The headers of every home's answer: a download that loads and runs nothing, in no frame. */
const INERT_HEADERS = {
    "content-security-policy": "default-src 'none'; frame-ancestors 'none'; sandbox",
    "content-disposition": "attachment",
    "x-content-type-options": "nosniff",
};

/** The path of a handle's packages below the universe's npm address. */
const HANDLE_PATH = /^\/\.npm\/(universe-[^/]+)(\/@([^/%]+)(?:\/|%2[fF]).+)$/u;

/** The JSON Schema of destack.json, as the platform the universe runs declares it. */
const SCHEMA = JSON.stringify(destackSchema);

/** The universe's own row, created with its database, as Kafka keeps its cluster.id. */
const universeRow = defineTable("universe", {
    /** The universe's scope, the row's one key. */
    scope: text("scope").primaryKey(),
    /** The universe's identifier, which a reset universe draws anew. */
    id: text("id").notNull(),
    /** The digest of the definition and the release last applied, absent before the first apply. */
    applied: text("applied"),
});

/** What a host runs a universe with. */
export interface UniverseOptions {
    /** The universe's definition. */
    readonly definition: UniverseDefinition;
    /** The universe's address, below whose origin each package serves at its mount. */
    readonly origin: UniverseOrigin;
    /** The migrated account database. */
    readonly database: DatabaseConnection;
    /** The universe's root keys, which store its identity keys and derive its secrets. */
    readonly keyring: Keyring;
    /** The key the journals fingerprint sensitive inputs under. */
    readonly callKey: CallKey;
    /** The emails of the account. */
    readonly mail: AccountMail;
    /** The applications at the providers people sign in through, none where the host has none. */
    readonly providers: BetterAuthAuthenticatorOptions["providers"];
    /** The storage of the universe's blobs, which its rows and call events reference. */
    readonly blobs: BlobStorage;
    /** The clock the universe runs at, and the network it sends to other origins through. */
    readonly environment: Environment;
    /** The wake-up of a host that evicts the universe between requests. */
    readonly alarm?: Alarm;
    /** Report a failure that no caller receives. */
    readonly report: (error: unknown) => void;
    /** The releases the universe's distribution has, which it opens before any forge's. */
    readonly distribution: readonly PackageRelease[];
    /** The builds of the distribution's releases. */
    readonly layer: BuildLayer;
    /** Whether federated OIDC issuer fetches are restricted to public addresses. */
    readonly isPublicOnly: boolean;
}

/** The packages every universe serves as builtins, from the releases its distribution ships. */
export const UNIVERSE_BUILTINS = [objectPackage, accountPackage, settingPackage, universePackage];

/** A registry of package releases, opened by version, and the releases it ships. */
export interface ReleaseRegistry {
    /** Open a package's release. */
    readonly open: (packageId: PackageId, release: string) => Promise<BuildReader>;
    /** The releases the distribution ships, which a scope runs of a package it installs none of. */
    readonly distribution: readonly PackageRelease[];
}

/** The packages of the universe itself, which its store serves acting as the universe. */
export const UNIVERSE_PACKAGES = [objectPackage, accountPackage, settingPackage, universePackage];

/** The packages whose followed objects the universe answers reads of: its catalogue. */
const UNIVERSE_CATALOGUE = [registryPackage];

/** The objects the universe follows: entitlements, public packages, releases, reviews and stars. */
const UNIVERSE_FOLLOWS = [
    ...Entitlement.objects,
    packageObject,
    release,
    channel,
    review,
    favorite,
];

/** What a process opens a universe over its database and blobs with. */
export interface UniverseOpenOptions {
    /** The universe's definition. */
    readonly definition: UniverseDefinition;
    /** The environment the universe runs in. */
    readonly environment: Environment<"files">;
    /** The universe's address, such as http://destack.localhost:4100 with its domains. */
    readonly origin: UniverseOrigin;
    /** The PostgreSQL URL of the migrated account database. */
    readonly database: string;
    /** The universe's root keys, as `LocalKeyring.generate` writes them. */
    readonly rootKey: string;
    /** The emails of the account. */
    readonly mail: AccountMail;
    /** The applications at the sign-in providers whose secrets the operator's environment holds. */
    readonly providers: ProviderClients;
    /** The directory of the universe's blobs when no bucket is set. */
    readonly directory: string;
    /** Bucket storing the universe's blobs under `blobs/`, replacing local disk when set. */
    readonly bucket?: Bucket;
    /** Report a failure that no caller receives. */
    readonly report: (error: unknown) => void;
    /** The releases the universe's distribution has, which it opens before any forge's. */
    readonly distribution: readonly PackageRelease[];
    /** The builds of the distribution's releases. */
    readonly layer: BuildLayer;
    /** Whether federated OIDC issuer fetches are restricted to public addresses. */
    readonly isPublicOnly: boolean;
}

/** What a process serves a universe over HTTP until shutdown with. */
interface UniverseRunOptions extends Omit<UniverseOpenOptions, "environment"> {
    /** The host environment: files, process signals and HTTP server. */
    readonly environment: Environment<"files" | "process" | "server">;
    /** The interface to listen on, `127.0.0.1` by default. */
    readonly hostname?: string;
    /** The port to listen on, or `0` for an ephemeral one. */
    readonly port: number;
    /** Optional loopback-only plain HTTP port serving `/livez` and `/readyz`. */
    readonly probePort?: number;
    /** The seconds a request may idle, the runtime's default when absent. */
    readonly idleTimeout?: number;
    /** Optional TLS certificate, key and client CA for HTTPS/mTLS termination. */
    readonly tls?: ServerTls;
    /** External abort signal requesting shutdown alongside SIGINT and SIGTERM. */
    readonly signal?: AbortSignal;
    /** Publish the listening URL once the server accepts requests. */
    readonly ready?: (address: URL) => Promise<void> | void;
}

/** A running universe: its packages over one store, each below its mount. */
export class Universe implements AsyncDisposable {
    /** The universe's database: the packages its store serves. */
    static readonly database = defineDatabase({
        name: "account",
        ...tablesOf({
            packages: UNIVERSE_PACKAGES,
            follows: UNIVERSE_FOLLOWS,
            tables: [universeRow],
        }),
    });

    /** The universe's address: its origin and its domains. */
    readonly origin: UniverseOrigin;
    /** The universe's identifier, drawn on its first start. */
    readonly id: Identifier<"universe">;
    /** Whether the universe serves requests, and why not. */
    readonly health: Health;
    /** What the universe declares. */
    readonly definition: UniverseDefinition;
    /** The server of each package, by its identifier. */
    readonly servers: ReadonlyMap<string, Server>;
    /** The store serving the universe's packages, which runs their internal methods in process. */
    readonly store: ObjectStore;
    /** The account package's server, which answers as the universe's issuer. */
    readonly issuer: Server;
    /** The servers' connections, whose sockets the universe's listener keeps through it. */
    readonly connections: ObjectConnectionHost;
    /** The universe's database. */
    get database(): DatabaseConnection {
        return this.store.database;
    }
    /** The universe's requests and sockets, which a listener serves. */
    get listening(): HostListening {
        return this.connections.listen((request) => this.fetch(request));
    }
    /** Owned resources opened by `Universe.open`, closed after the universe drains. */
    #owned: AsyncDisposableStack | undefined;
    /** Aborts the store's loop. */
    readonly #stopping: AbortController;
    /** The store's running loop. */
    readonly #running: Promise<void>;
    /** Closes the publishers of the homes the store follows. */
    readonly #publishers: DisposableStack;
    /** The universe's issuer as a client, exchanging callers' tokens for their packages'. */
    readonly #exchanger: Issuer;
    /** Sends to other origins, and to the universe's own in process. */
    readonly #send: Fetch;
    /** Verifies access tokens issued by this universe. */
    readonly #verifier: TokenVerifier;
    /** Reads the person a browser session signs in. */
    readonly #authenticator: BetterAuthAuthenticator;
    /** Answers the approval view's reads and decisions. */
    readonly #approvals: ApprovalRequestEndpoint;
    /** The endpoint that stops a space's emails to an address. */
    readonly #suppressions: SuppressionEndpoint;

    /** Create a started universe. */
    private constructor(started: {
        readonly origin: UniverseOrigin;
        readonly id: Identifier<"universe">;
        readonly health: Health;
        readonly definition: UniverseDefinition;
        readonly servers: ReadonlyMap<string, Server>;
        readonly store: ObjectStore;
        readonly issuer: Server;
        readonly connections: ObjectConnectionHost;
        readonly stopping: AbortController;
        readonly running: Promise<void>;
        readonly publishers: DisposableStack;
        readonly exchanger: Issuer;
        readonly send: Fetch;
        readonly keyring: Keyring;
        readonly verifier: TokenVerifier;
        readonly authenticator: BetterAuthAuthenticator;
    }) {
        // set the fields
        this.origin = started.origin;
        this.id = started.id;
        this.health = started.health;
        this.definition = started.definition;
        this.servers = started.servers;
        this.store = started.store;
        this.issuer = started.issuer;
        this.connections = started.connections;
        this.#stopping = started.stopping;
        this.#running = started.running;
        this.#publishers = started.publishers;
        this.#exchanger = started.exchanger;
        this.#send = started.send;
        this.#verifier = started.verifier;
        this.#authenticator = started.authenticator;
        this.#approvals = new ApprovalRequestEndpoint({
            origin: started.origin,
            store: started.store,
            authenticator: started.authenticator,
            send: started.send,
        });
        this.#suppressions = new SuppressionEndpoint(started);
    }

    /** Migrate the universe's database to this release, then start its packages over it. */
    static async start(options: UniverseOptions): Promise<Universe> {
        // read the universe's options at the start time
        const { database, keyring, callKey, definition } = options;
        const { origin } = options.origin;
        const { clock, network } = options.environment;
        const now = clock.now();

        // migrate the universe's tables in the universe's scope
        await database.migrate(Universe.database.tables, { scope: Scope.universe.id });
        const { id, applied } = await Universe.#row(database, options.environment);

        // record the universe's calls as call events, their segments in its blobs
        const { environment } = options;
        const blobs = new BlobStore({ storage: options.blobs, database, environment });
        const events = new EventStore({
            blobs,
            kinds: [call.eventKind()],
            personal: new DatabasePersonalKeyring(database, keyring, options.environment),
            environment: options.environment,
        });

        // resolve the sign-in, the session and the universe once the store exists
        const signIn = Promise.withResolvers<BetterAuthAuthenticator>();
        const connected = Promise.withResolvers<Session>();
        const serving = Promise.withResolvers<Universe>();

        // locate spaces from the universe's directory
        const directory = new Directory(database.snapshot());

        // follow each home over one publisher, closed with the universe
        const publishers = new Map<string, Publisher>();
        const following = new DisposableStack();
        const releases: ReleaseRegistry = {
            open: async (packageId, named) => {
                // open a release of the distribution from its layer
                const distributed = PackageRelease.select(options.distribution, packageId, named);
                if (distributed !== undefined) {
                    const image = present(
                        options.layer.image(distributed.image),
                        `image ${distributed.image}`,
                    );

                    return await present(options.layer.build(image.root), `build ${image.root}`);
                }

                // find the forge in the home of the package's publisher, refusing an unclaimed package
                const owner = await directory.owner(packageObject, packageId);
                if (owner === undefined) {
                    throw RegistryError.of(
                        "PUBLISHER_NOT_FOUND",
                        `publisher of package '${packageId}' not found`,
                    );
                }
                const home = Account.home(owner);

                // resolve the release there as the universe, then open its root build
                const session = await connected.promise;
                const registry = session.client(registryPackage, {
                    partition: home,
                    url: directory,
                });
                const found = await Release.find(
                    registry,
                    home,
                    packageId,
                    ReleaseSource.of(named),
                );
                const mount = await directory.package(home, registryPackage.id, clock.now());
                const builds = `${mount}${registryPackage.mounts.builds.path}`;

                return await RemoteBuildStore.open(
                    builds,
                    session.fetch(registryPackage.id, { partition: home }),
                    found.image,
                    options.environment.crypto,
                );
            },
            distribution: options.distribution,
        };

        // decide each account's plan over the rows replicated from the platform's home
        const { handle } = definition.platform;
        const entitlement = (accountId: Identifier<"account">) => ({
            decide: async (use: EntitlementUse) => {
                // read the plan from the platform's home, where finance sells
                const platform = present(
                    await Account.byHandle(database.snapshot(), handle),
                    "the platform's account",
                );
                const followed = Entitlement.shape("every", Account.home(platform.id));
                const plan = new Entitlement(database, accountId, followed);

                return await plan.decide(use, clock.now());
            },
        });

        // follow those rows from the platform's home
        const shapes = [
            Shape.per(account, {
                parameters: async () => undefined,
                where: () => ({ handle }),
                shape: async (row) => Entitlement.shape("every", Account.home(row.id)),
            }),
        ];

        // serve the object, account, setting and universe packages over one store, acting as the universe
        const implementations = [
            objectServer,
            serveAccount({
                universe: options.origin,
                keyring,
                resolver: new DnsOverHttps((request) => network.fetch(request)),
                installations: definition.platform.installations,
                signIn: signIn.promise,
                entitlement,
                entitlementWatches: Entitlement.watches,
                mail: options.mail,
            }),
            serveSetting({ after: [] }),
            defineServer(universePackage, {
                follows: UNIVERSE_FOLLOWS,
                shapes,
            }),
        ];

        // serve each as a builtin, from a build
        const builtins = await Promise.all(
            implementations.map(async (implementation): Promise<PackageSource> => {
                // open the build of the newest release the distribution ships
                const { package: builtin } = implementation;
                const shipped = present(
                    PackageRelease.newest(releases.distribution, builtin.id),
                    `the release of builtin '${builtin.name}'`,
                );
                const build = await releases.open(builtin.id, shipped.package.version);

                // NOTE #Incomplete: the universe's builtins describe their root builds alone
                return { kind: "builtin", implementation, build, dependencies: async () => [] };
            }),
        );
        const store: ObjectStore = new ObjectStore({
            // open the version a value names, else the distribution's release or the latest published
            release: async (_view, _scope, packageId, version) => {
                const shipped = PackageRelease.newest(releases.distribution, packageId);
                const named = version ?? shipped?.package.version ?? LATEST_CHANNEL;

                return await releases.open(packageId, named);
            },
            servers: builtins,
            // follow no chain at the universe, the root of every chain
            chain: async () => undefined,
            principal: Scope.universe,
            partitions: [Scope.universe.id],
            directory: { claim },
            environment: options.environment,
            callKey,
            events,
            origin: { package: PackageVersion.of(accountPackage) },
            // follow the homes where their machines answer
            publisher: (scope) => {
                // follow each home over one publisher, closed with the universe
                const known = publishers.get(scope);
                if (known !== undefined) {
                    return known;
                }
                const publisher = following.use(
                    directory.publisher(
                        scope,
                        async (request) =>
                            (await connected.promise).credential.authorize(
                                request,
                                objectPackage.id,
                                {},
                            ),
                        options.environment,
                    ),
                );
                publishers.set(scope, publisher);

                return publisher;
            },
        });

        // apply the definition and ensure the universe identity under one Postgres transaction advisory lock
        const platform = new Platform(store, definition.platform);
        const { image } = present(
            PackageRelease.newest(releases.distribution, accountPackage.id),
            `the release of builtin '${accountPackage.name}'`,
        );
        const digest = await Digest.json({ definition, image }, options.environment.crypto);
        const runBootstrap = async () => {
            // re-read applied digest under the lock before applying regions and platform
            const [currentRow] = await database
                .select({ applied: universeRow.applied })
                .from(universeRow)
                .where(eq(universeRow.scope, Scope.universe.id));
            const currentApplied = currentRow?.applied ?? applied;
            const isApplied = currentApplied === digest && (await platform.isOperatorInvited(now));
            if (!isApplied) {
                await Region.apply(store, definition.regions);
                await platform.apply(now);
                await database
                    .update(universeRow)
                    .set({ applied: digest })
                    .where(eq(universeRow.scope, Scope.universe.id));
            }

            return await IdentityKeystore.universe(
                keyring,
                database,
                IdentityRegistry.of(store),
                options.environment,
            );
        };
        const keystore =
            database.dialect === "postgresql"
                ? await database.transaction(async (lockTransaction) => {
                      await lockTransaction.all(
                          sql`SELECT pg_advisory_xact_lock(hashtext('destack.universe.bootstrap'))`,
                      );

                      return await runBootstrap();
                  })
                : await runBootstrap();

        // key the universe's sensitive columns with its identity's column key
        await keystore.key(database, Scope.universe.id);
        const { issuer } = options.origin;
        signIn.resolve(
            await BetterAuthAuthenticator.create({
                keystore,
                callKey,
                universe: options.origin,
                universeId: id,
                ipAddress: { ipAddressHeaders: [CLIENT_ADDRESS_HEADER] },
                database,
                providers: options.providers,
                objects: store,
                events,
                mail: options.mail,
                isPublicOnly: options.isPublicOnly,
            }),
        );

        // call packages in spaces as the universe, with tokens its identity signs, its own origin on loopback
        const identity = keystore.identityOf(database, Scope.universe, {
            issuer,
            environment: options.environment,
            send: async (request) =>
                request.url.startsWith(origin)
                    ? await (await serving.promise).fetch(request)
                    : await network.fetch(request),
        });
        const session = new Session(identity, {
            universe: origin,
            send: identity.send,
            bookmark: new Bookmark(),
            environment: options.environment,
        });
        connected.resolve(session);

        // answer each package to bearers of the universe's access tokens
        const verifier = AccountAuthentication.universe(
            database.snapshot(),
            issuer,
            options.environment,
        );
        const connections = new ObjectConnectionHost(options.environment.telemetry);
        const catalogue = UNIVERSE_CATALOGUE.map((catalogued) =>
            store.implement(
                catalogued,
                UNIVERSE_FOLLOWS.filter((object) => object.package.id === catalogued.id),
            ),
        );
        const servers = new Map(
            [...store.packages, ...catalogue].map((implementation) => [
                implementation.package.id,
                Server.start({
                    ...implementation,
                    sockets: connections.sockets,
                    environment: options.environment,
                    health: new Health(implementation.package.name, options.environment.telemetry),
                    resources: new ResourceContext(),
                    authenticate: async (request) => {
                        // take a bearer token, else the page session
                        const audience = implementation.package.id;
                        const bearer = await AccountAuthentication.bearer(request, verifier, {
                            audience,
                            now: clock.now(),
                        });

                        return (
                            bearer ?? (await (await signIn.promise).authenticate(request, audience))
                        );
                    },
                    authorizeMachine: async () => {},
                    drainTimeout: DRAIN_MILLISECONDS,
                }),
            ]),
        );

        // serve the issuer through the account package's server, which every universe serves
        const accounts = servers.get(accountPackage.id);
        if (accounts === undefined) {
            throw UniverseError.of("ISSUER_BROKEN", "the universe serves no account package");
        }
        // run the store's jobs in its loop
        const stopping = new AbortController();
        const running = store
            .run(stopping.signal, options.alarm === undefined ? {} : { alarm: options.alarm })
            .catch((error: unknown) => {
                // report failures
                if (error !== stopping.signal.reason) {
                    options.report(error);
                }
            });
        // take each server's connections, then start
        for (const [packageId, server] of servers) {
            connections.serve(PackageId.parse(packageId), server);
        }

        // create the universe and mark it up once its servers are ready
        const health = new Health("universe", options.environment.telemetry);
        health.set("up", "it serves");
        const exchanger = new Issuer(issuer, identity.send, options.environment, new Bookmark());
        const universe = new Universe({
            origin: options.origin,
            id,
            health,
            definition,
            servers,
            store,
            issuer: accounts,
            connections,
            stopping,
            running,
            publishers: following,
            exchanger,
            send: identity.send,
            keyring,
            verifier,
            authenticator: await signIn.promise,
        });
        serving.resolve(universe);

        return universe;
    }

    /** Replace a lost machine with its replacement across all its spaces in one transaction. */
    static async replace(options: {
        readonly database: string;
        readonly fromMachine: Identifier<"machine">;
        readonly toMachine: Identifier<"machine">;
        readonly environment: Environment;
    }): Promise<readonly { readonly space: Identifier<"space">; readonly epoch: number }[]> {
        await using database = await connectPostgres(options.database, Universe.database, {
            environment: options.environment,
            schema: UNIVERSE_SCHEMA,
        });

        return await Placement.replace(database, options.fromMachine, options.toMachine);
    }

    /** Open a universe over its Postgres database, blobs and root keys, ready to serve. */
    static async open(options: UniverseOpenOptions): Promise<Universe> {
        // open the database, the blobs and the root keys
        await using stack = new AsyncDisposableStack();
        const database = stack.use(
            await connectPostgres(options.database, Universe.database, {
                environment: options.environment,
                schema: UNIVERSE_SCHEMA,
            }),
        );
        const blobs =
            options.bucket === undefined
                ? await LocalBlobStorage.open(
                      join(options.directory, "universe-blobs"),
                      options.environment,
                      { synchronous: "full" },
                  )
                : new BucketBlobStorage(options.bucket, "blobs/", options.environment, {
                      kind: "file",
                  });
        const keyring = await LocalKeyring.read(options.rootKey, options.environment);
        const key = CallKey.of(keyring, options.environment.crypto);

        // start the universe's packages and wait until every server serves
        const universe = await Universe.start({
            distribution: options.distribution,
            layer: options.layer,
            definition: options.definition,
            origin: options.origin,
            database,
            keyring,
            callKey: () => key,
            mail: options.mail,
            providers: options.providers,
            blobs,
            environment: options.environment,
            isPublicOnly: options.isPublicOnly,
            report: (error) => options.report(error),
        });
        await Promise.all([...universe.servers.values()].map((server) => server.ready()));
        universe.#owned = stack.move();

        return universe;
    }

    /** Open a universe and serve it over HTTP until shutdown, draining on SIGINT or SIGTERM. */
    static async run(options: UniverseRunOptions): Promise<void> {
        // open the universe and serve HTTP endpoints until shutdown
        await using stack = new AsyncDisposableStack();
        const universe = stack.use(await Universe.open(options));
        await serveProcess({
            endpoints: [
                {
                    hostname: options.hostname ?? "127.0.0.1",
                    port: options.port,
                    fetch: (request) => universe.fetch(request),
                    sockets: universe.connections.host,
                    ...(options.idleTimeout === undefined
                        ? {}
                        : { idleTimeout: options.idleTimeout }),
                    ...(options.tls === undefined ? {} : { tls: options.tls }),
                },
                ...(options.probePort === undefined
                    ? []
                    : [
                          {
                              hostname: "127.0.0.1",
                              port: options.probePort,
                              fetch: async (request: Request) => {
                                  const path = new URL(request.url).pathname;

                                  return path === "/livez" || path === "/readyz"
                                      ? await universe.fetch(request)
                                      : new Response(null, { status: 404 });
                              },
                          },
                      ]),
            ],
            environment: options.environment,
            ...(options.signal === undefined ? {} : { signal: options.signal }),
            ready: async ([address]) => {
                if (address !== undefined) {
                    await options.ready?.(address);
                }
            },
            close: async () => {
                await stack.disposeAsync();
            },
        });
    }

    /** Read the universe's row, drawing its identifier once, the first writer's kept. */
    static async #row(
        database: DatabaseConnection,
        environment: UniverseOptions["environment"],
    ): Promise<{ readonly id: Identifier<"universe">; readonly applied: string | null }> {
        // draw an identifier once, keeping one another start drew first
        const drawn = Identifier.create("universe", environment);
        await database
            .insert(universeRow)
            .values({ scope: Scope.universe.id, id: drawn })
            .onConflictDoNothing();
        const [row] = await database
            .select()
            .from(universeRow)
            .where(eq(universeRow.scope, Scope.universe.id));
        const found = present(row, "the universe's row");

        return { id: schema.identifier("universe").parse(found.id), applied: found.applied };
    }

    /** Serve a request at the universe's origin, allowing CORS from Home's pages. */
    async fetch(request: Request): Promise<Response> {
        // answer CORS preflight for Home's origin alone
        const origin = request.headers.get("origin");
        const isTrustedPage = origin === this.origin.pages && origin !== this.origin.origin;
        if (request.method === "OPTIONS") {
            if (isTrustedPage) {
                return new Response(null, {
                    status: 204,
                    headers: {
                        "access-control-allow-origin": origin,
                        "access-control-allow-credentials": "true",
                        "access-control-allow-methods": "GET, POST, OPTIONS",
                        "access-control-allow-headers":
                            UniverseOrigin.corsRequestHeaders.join(", "),
                        "access-control-max-age": String(CORS_MAX_AGE_SECONDS),
                        vary: "Origin",
                    },
                });
            }

            // let MCP answer its own cross-origin preflight; refuse all other origins
            const path = UniverseOrigin.path(new URL(request.url).pathname);
            if (path === "mcp") {
                return await this.#serveMcp(request);
            }

            return new Response(null, { status: 403, headers: { vary: "Origin" } });
        }

        // route the request, varying every answer by Origin and adding CORS headers for Home
        const response = await this.#route(request);
        if (response.status === 101) {
            return response;
        }
        const headers = new Headers(response.headers);
        headers.append("vary", "Origin");
        if (isTrustedPage) {
            headers.set("access-control-allow-origin", origin);
            headers.set("access-control-allow-credentials", "true");
            headers.set(
                "access-control-expose-headers",
                UniverseOrigin.corsResponseHeaders.join(", "),
            );
        }

        return new Response(response.body, {
            status: response.status,
            statusText: response.statusText,
            headers,
        });
    }

    /** Route a request at the universe's origin, by what its path addresses. */
    #route(request: Request): Promise<Response> {
        // answer liveness and readiness probes before routing
        const probed = Health.probe(request, this.health.check());
        if (probed !== undefined) {
            return Promise.resolve(probed);
        }

        // serve the issuer through the account package's oauth mount
        const { pathname } = new URL(request.url);
        const link = UniverseOrigin.link(pathname);
        const object = ObjectPermalink.from(pathname);
        const path = UniverseOrigin.path(pathname);
        if (path === "issuer") {
            return this.issuer.fetch(Universe.#withClientAddress(request));
        } else if (path === "approval") {
            return this.#approvals.fetch(request);
        } else if (path === "stop") {
            return this.#suppressions.fetch(request);
        } else if (link !== undefined) {
            return this.#open(link, request);
        } else if (object !== undefined) {
            return this.#permalink(object, request);
        } else if (path === "npm") {
            return this.#serveNpm(request);
        } else if (path === "schema") {
            return this.#schema();
        } else if (path === "mcp") {
            return this.#serveMcp(request);
        }

        // answer the package mounted at the path, nothing elsewhere
        const mounted = PackageMount.of(request);
        const server = mounted === undefined ? undefined : this.servers.get(mounted.packageId);

        return mounted === undefined || server === undefined
            ? Promise.resolve(new Response(null, { status: 404 }))
            : server.fetch(mounted.request);
    }

    /** Copy a request with the client address header derived solely from Forwarded. */
    static #withClientAddress(request: Request): Request {
        // drop any caller-supplied address headers and forward only the verified hop address
        const headers = new Headers(request.headers);
        headers.delete(CLIENT_ADDRESS_HEADER);
        headers.delete("x-forwarded-for");
        const forwarded = Forwarded.first(request).for;
        if (forwarded !== undefined) {
            headers.set(CLIENT_ADDRESS_HEADER, clientAddress(forwarded));
        }

        return copyRequest(request, { headers });
    }

    /** Answer a request below the npm address: a handle's package, else 404. */
    async #serveNpm(request: Request): Promise<Response> {
        // read the universe and the package the path addresses
        const { pathname } = new URL(request.url);
        const [, id, path, handle] = HANDLE_PATH.exec(pathname) ?? [];

        // answer 404 for another universe's npm address, as a reset universe is a new registry
        if (id !== this.id) {
            return new Response(null, { status: 404 });
        }
        // refuse anything but reads, as npm clients only read
        else if (request.method !== "GET" && request.method !== "HEAD") {
            return new Response(null, { status: 405, headers: { allow: "GET, HEAD" } });
        }
        // forward a handle's package to its forge
        else if (path !== undefined && handle !== undefined) {
            return await this.#serveHandle(request, handle, path);
        }
        // answer 404 for any other path
        else {
            return new Response(null, { status: 404 });
        }
    }

    /** Forward a handle's package to the npm mount of the registry in its account's home. */
    async #serveHandle(request: Request, handle: string, path: string): Promise<Response> {
        // answer 404 for a handle no account holds, as npm clients expect
        const snapshot = this.store.database.snapshot();
        const owner = await Account.byHandle(snapshot, handle);
        if (owner === undefined) {
            return new Response(null, { status: 404 });
        }

        // forward it with the npm address its listings link to
        const { pathname } = new URL(UniverseOrigin.npm(this.origin.origin, this.id));

        return await this.#forward(request, Account.home(owner.id), snapshot, registryPackage.id, {
            mount: registryPackage.mounts.npm.path,
            path,
            headers: { [NPM_PREFIX_HEADER]: pathname },
        });
    }

    /** Answer destack.json's JSON Schema. */
    #schema(): Promise<Response> {
        return Promise.resolve(
            new Response(SCHEMA, {
                headers: { "content-type": "application/schema+json", "cache-control": "no-cache" },
            }),
        );
    }

    /** Serve universe-level MCP Streamable HTTP and RFC 9728 metadata. */
    #serveMcp(request: Request): Promise<Response> {
        const http = new StreamableHttp({
            authorizationServers: [this.origin.issuer],
            authenticate: async (incoming, { isReadOnly }) => {
                // verify the caller's Bearer token for this universe MCP endpoint
                const token = Bearer.token(incoming.headers.get("authorization"));
                if (token === undefined) {
                    return undefined;
                }
                const mcpPath = isReadOnly ? MCP_READONLY_PATH : MCP_PATH;
                const now = this.store.environment.clock.now();
                const authentication = await AccountAuthentication.bearer(
                    incoming,
                    this.#verifier,
                    {
                        audience: accountPackage.id,
                        now,
                        resource: [
                            PackageId.resource(accountPackage.id),
                            `${new URL(incoming.url).origin}${mcpPath}`,
                        ],
                    },
                );
                if (authentication === undefined) {
                    return undefined;
                }
                const caller = AccessContext.authenticated(authentication, now);
                const backend = new UniverseMcpBackend({
                    store: this.store,
                    exchanger: this.#exchanger,
                    send: this.#send,
                    caller,
                    token,
                    isReadOnly,
                });

                return new McpServer(backend, { isReadOnly });
            },
        });

        return http.fetch(request);
    }

    /** Redirect an app link to its installation, or forward a repository link to its registry. */
    async #open(link: UniverseLink, request: Request): Promise<Response> {
        // redirect an app's link to its origin, and Home's to its place at the space's
        if (link.kind === "app") {
            const { domains } = this.origin;
            const { name, ...home } = link.installation;
            const isHome = name === HOME_INSTALLATION;
            const hostname = isHome
                ? SpaceOrigin.format(home, domains.space)
                : InstallationOrigin.format(link.installation, domains.space);
            const { search } = new URL(request.url);
            const below = link.path === "" ? "/" : link.path;
            const path = isHome ? `/${HOME_INSTALLATION}${link.path}` : below;

            return new Response(null, {
                status: 303,
                headers: { location: `${this.origin.url(hostname)}${path}${search}` },
            });
        }

        // forward a repository to the registry of its space, refusing an unclaimed handle
        const snapshot = this.store.database.snapshot();
        const owner = await Account.byHandle(snapshot, link.handle);
        if (owner === undefined) {
            return new Response(null, { status: 404 });
        }

        return await this.#forwardRepository(request, owner, link.name, snapshot);
    }

    /** Forward a request to a repository's space, or to its account's home for an unknown name. */
    async #forwardRepository(
        request: Request,
        owner: Account,
        name: string,
        snapshot: Snapshot,
    ): Promise<Response> {
        // find the space of the repository among its account's
        const claimed = await Claim.owner(
            snapshot.read(claimTable),
            Claim.key(repository, "name", [owner.id, name]),
        );
        const home = Account.home(owner.id);
        const found = schema.identifier("space").safeParse(claimed?.objectScope);
        const row =
            found.success && found.data !== home
                ? await snapshot
                      .read(space.table)
                      .findFirst({ where: { id: found.data, scope: owner.id } })
                : undefined;
        const target = {
            mount: registryPackage.mounts.git.path,
            path: new URL(request.url).pathname,
        };
        if (row === undefined) {
            return await this.#forward(request, home, snapshot, registryPackage.id, target);
        }

        // answer a served caller, and tell one who may list the space its failure
        const [answer] = await Promise.allSettled([
            this.#forward(request, row.id, snapshot, registryPackage.id, target),
        ]);
        const isServed = answer.status === "fulfilled" && answer.value.status < ERROR_STATUS;
        if (isServed || (await this.#isListed(row, await this.#caller(request)))) {
            if (answer.status === "rejected") {
                throw answer.reason;
            }

            return answer.value;
        }

        // answer anyone else as the home answers an unknown name
        const headers = new Headers(request.headers);
        for (const header of BODY_HEADERS) {
            headers.delete(header);
        }
        const unread = new Request(request.url, { headers });

        return await this.#forward(unread, home, snapshot, registryPackage.id, target);
    }

    /** Authenticate a request's account token, absent without a valid one. */
    async #caller(request: Request): Promise<Authentication | undefined> {
        const token = presentedToken(request);

        return token === undefined
            ? undefined
            : await this.#verifier
                  .verify(token, {
                      audience: accountPackage.id,
                      now: this.store.environment.clock.now(),
                  })
                  .catch((error: unknown) => {
                      // take a refused token as none, failing loudly on anything else
                      if (!AccessError.is(error)) {
                          throw error;
                      }

                      return undefined;
                  });
    }

    /** Report whether a caller may list a space. */
    async #isListed(
        row: SelectRecord<typeof space.table>,
        authentication: Authentication | undefined,
    ): Promise<boolean> {
        // list nothing for an anonymous caller
        if (authentication === undefined) {
            return false;
        }

        // decide it as the space's account does
        const now = this.store.environment.clock.now();
        const caller = AccessContext.authenticated(authentication, now);
        const reading = Transaction.reading(this.store.database);
        const authorization = await this.store.authorize(reading, row.scope, caller);
        const type = this.store.requireType(space.typeReference);
        const { rows: listed } = await authorization.filter(type, type.permission("list"), [row], {
            snapshot: authorization.snapshot,
        });

        return listed.length > 0;
    }

    /** Redirect an object's permalink to its space's Home, for a person who may list the space. */
    async #permalink(object: ObjectReference, request: Request): Promise<Response> {
        // send a signed-out person to sign in, returning to the permalink
        const authentication = await this.#authenticator.navigate(request, accountPackage.id);
        if (authentication === undefined) {
            const page = this.origin.page("signIn").href;
            const location = UniverseOrigin.leave(page, this.origin.pages, request.url);

            return new Response(null, { status: 303, headers: { location, ...PAGE_LOAD_HEADERS } });
        }

        // read the object's space, a space's own itself, else answer as for one hidden
        const snapshot = this.store.database.snapshot();
        const isSpace = space.is(object);
        const spaceId = schema.identifier("space").safeParse(isSpace ? object.id : object.scope);
        const row = spaceId.success
            ? await snapshot.read(space.table).findFirst({ where: { id: spaceId.data } })
            : undefined;
        if (row === undefined) {
            return Universe.#missing(request);
        }

        // tell a person who may not list the space nothing of whether it exists
        if (!(await this.#isListed(row, authentication))) {
            return Universe.#missing(request);
        }

        // redirect to the object's path below its space's link, a space to its Home, at the owner's handle
        const owner = await snapshot.read(account.table).findFirst({ where: { id: row.scope } });
        const { handle } = present(owner, `the owner '${row.scope}' of space '${row.id}'`);
        const path = `/${HOME_INSTALLATION}${isSpace ? "" : ObjectPermalink.of(object)}`;
        const location = `${this.origin.origin}${SpaceAddress.link({ handle, space: row.name }, path)}`;

        return new Response(null, { status: 302, headers: { location, ...PAGE_LOAD_HEADERS } });
    }

    /** Answer an object that is missing or hidden from the person with the same page. */
    static #missing(request: Request): Response {
        const failure = Failure.of(ViewError.of("OBJECT_NOT_FOUND", "object not found"));
        const headers = { "content-type": "text/html; charset=utf-8", ...PAGE_LOAD_HEADERS };

        return new Response(FailurePage.document(failure, request), {
            status: 404,
            headers,
        });
    }

    /** Forward a request below a package's mount in a space, as its caller. */
    async #forward(
        request: Request,
        spaceId: Identifier<"space">,
        snapshot: Snapshot,
        packageId: PackageId,
        target: {
            /** The path of the mount. */
            readonly mount: string;
            /** The path below the mount. */
            readonly path: string;
            /** The headers the mount reads beside the caller's. */
            readonly headers?: Readonly<Record<string, string>>;
        },
    ): Promise<Response> {
        // locate the package in the space, on its machine now
        const now = this.store.environment.clock.now();
        const endpoint = await new Directory(snapshot).package(spaceId, packageId, now);
        const { search } = new URL(request.url);
        const url = `${endpoint}${target.mount}${target.path}${search}`;

        // exchange the caller's account token for the package's in the space, an anonymous caller going on as one
        const headers = selectHeaders(request.headers, REQUEST_HEADERS, target.headers);
        const presented = presentedToken(request);
        if (presented !== undefined) {
            const exchanged = await this.#exchanger
                .exchange({ token: presented, type: ACCESS_TOKEN_TYPE }, packageId, {
                    partition: spaceId,
                })
                .then(
                    (granted) => ({ granted }),
                    (error: unknown) => {
                        // answer the issuer's refusal as a 401, failing loudly on anything else
                        if (!OAuthError.is(error)) {
                            throw error;
                        }

                        return { refused: error.message };
                    },
                );
            if ("refused" in exchanged) {
                return new Response(exchanged.refused, {
                    status: 401,
                    headers: { "www-authenticate": BasicCredential.challenge(REALM) },
                });
            }
            headers.set("authorization", `Bearer ${exchanged.granted.accessToken}`);
        }

        // send it on to the space, refusing as a gateway does when the network cannot reach its machine
        const answer = await this.#send(
            new Request(url, {
                method: request.method,
                headers,
                body: request.body,
                redirect: "manual",
            }),
        ).catch((cause: unknown) => {
            if (!(cause instanceof TypeError)) {
                throw cause;
            }
            const message = `could not reach the registry at '${endpoint}'`;
            const refusal = UniverseError.of("REGISTRY_UNREACHABLE", message, { cause });

            return CallError.response(refusal, this.store.environment.telemetry);
        });

        // answer inert content, challenging an unauthenticated caller for the credentials git sends
        const answered = selectHeaders(answer.headers, RESPONSE_HEADERS, INERT_HEADERS);
        if (answer.status === UNAUTHORIZED_STATUS) {
            answered.set("www-authenticate", BasicCredential.challenge(REALM));
        }

        return new Response(answer.body, { status: answer.status, headers: answered });
    }

    /** Wait until the store's loop is idle, or until a deadline. */
    async idle(deadline?: number): Promise<void> {
        await this.store.idle(deadline);
    }

    /** Stop the store's loop, drain every package, then close the homes' publishers. */
    async [Symbol.asyncDispose](): Promise<void> {
        // refuse readiness probes while draining
        this.health.set("draining", "it drains its packages");

        // stop the loop and drain the packages
        this.#stopping.abort();
        await this.#running;
        await Promise.all([...this.servers.values()].map((server) => server.close()));

        // close the publishers the store followed through, then any owned database
        this.#publishers.dispose();
        await this.#owned?.disposeAsync();
    }
}

/** Read the account token a request presents, as a bearer or as git's password. */
function presentedToken(request: Request): string | undefined {
    const authorization = request.headers.get("authorization");

    return Bearer.token(authorization) ?? BasicCredential.read(authorization)?.password;
}

/** Select the listed headers, adding others. */
function selectHeaders(
    headers: Headers,
    names: readonly string[],
    added: Readonly<Record<string, string>> = {},
): Headers {
    // start from the added ones, then take each listed one that is there
    const selected = new Headers(added);
    for (const name of names) {
        const value = headers.get(name);
        if (value !== null) {
            selected.set(name, value);
        }
    }

    return selected;
}

/** Extract a bare IP address from an RFC 7239 Forwarded `for` node. */
function clientAddress(forwarded: string): string {
    // unwrap bracketed IPv6 nodes (with optional :port)
    if (forwarded.startsWith("[")) {
        const end = forwarded.indexOf("]");

        return end > 1 ? forwarded.slice(1, end) : forwarded;
    }

    // strip optional :port from an IPv4 node while leaving bare IPv6 intact
    const colon = forwarded.indexOf(":");
    const isIpv4WithPort = colon !== -1 && forwarded.indexOf(":", colon + 1) === -1;

    return isIpv4WithPort ? forwarded.slice(0, colon) : forwarded;
}
