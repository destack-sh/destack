import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Bucket } from "@destack/bucket";
import type { BuildStore } from "@destack/build/store";
import { SqliteDatabaseHost, connectBunSqlite } from "@destack/db/sqlite/host";
import { PostgresDatabaseHost } from "@destack/db/postgres";
import { mailProvider, type MailTransport } from "@destack/email/transport";
import { GitStorage, gitProvider } from "@destack/git/host";
import type { Connector } from "@destack/resource";
import { type SpaceProvider, type StoreProvider, gitStorage } from "@destack/installation/object";
import * as packageRuntime from "@destack/package/runtime";
import { Traffic } from "../gateway/traffic.ts";
import { Authentication, Caller, principal } from "@destack/access";
import type { ChainOptions } from "@destack/access/authorizer";
import { SpaceOrigin, UniverseOrigin } from "@destack/account/address";
import {
    Directory,
    type Enrollment,
    Issuer,
    type Credential,
    type MachineKey,
    Session,
    type TokenBinding,
} from "@destack/account/client";
import { AccountError } from "@destack/account/error";
import {
    Bookmark,
    type ObjectClient,
    type ObjectsOf,
    ObjectConnection,
    ObjectCollection,
} from "@destack/object/client";
import { ObjectError } from "@destack/object/error";
import { IdentityRegistry } from "@destack/account/identity";
import * as accountObject from "@destack/account/object";
import { Identity, Key, placement } from "@destack/account/object";
import accountPackage from "@destack/account/package";
import { and, defineTable, eq, integer, or, Table, text, type SelectRecord } from "@destack/db";
import {
    type DatabaseCluster,
    type DatabaseConnection,
    databaseProvider,
    type Snapshot,
    type Following,
    Tracker,
} from "@destack/db/database";
import {
    type Cache,
    type Environment,
    type FetchOptions,
    copyRequest,
    Deadline,
    HostAddress,
    Once,
    Forwarded,
    Semaphore,
    abortable,
    type Telemetry,
    WebSocketUpgrade,
} from "@destack/environment";
import type { Keyring } from "@destack/identity";
import { SpaceArchiveStore } from "../space/archive/index.ts";
import {
    CallError,
    ClaimLookup,
    claimTable,
    type Fetch,
    type ObjectType,
    Shape,
    type MethodInput,
    type Package,
    PackageMount,
    SERVER_EXPORT,
    SpaceMount,
} from "@destack/object";
import { VIEW_EXPORT, ViewState } from "@destack/view/declare";
import {
    type ProcedureContext,
    type RequestContext,
    type Server,
    Health,
    type HealthState,
    type ObjectStore,
    type OpenApiSchemaCache,
    STARTING_RETRY_MILLISECONDS,
    type Voucher,
} from "@destack/object/server";
import { Distribution, PackageId } from "@destack/package";
import {
    TUNNEL_PATH,
    TUNNEL_TOKEN_LIFETIME_MILLISECONDS,
    TunnelClient,
    type TunnelStatus,
} from "@destack/tunnel";
import {
    ANY_PARTITION,
    Bearer,
    type PartitionId,
    SPACE_KEY,
    TokenVerifier,
} from "@destack/access/token";
import { ReplicaSet, Scope, type Publisher, type Subject } from "@destack/sync";
import {
    type EphemeralHost,
    serveProcess,
    SocketHost,
    type SocketDelivery,
} from "@destack/object/workload";
import { ProcessRelay, Tunnel } from "@destack/relay/server";
import { SocketBridge } from "../gateway/bridge.ts";
import {
    canonicalize,
    type Digest,
    type Identifier,
    present,
    schema,
    Version,
} from "@destack/schema";
import * as stackObject from "@destack/installation/object";
import installationPackage from "@destack/installation/package";
import type { BuildKey } from "@destack/installation/object";
import type { Runtime } from "../runtime/runtime.ts";
import { TransferHandoff } from "../transfer/handoff.ts";
import type { MachineEnrollment } from "./enrollment.ts";
import { MachineAlarm } from "./alarm.ts";
import { BuildCache } from "./builds.ts";
import { type ActivationPolicy, DEFAULT_IDLE_MILLISECONDS, SpacePool } from "../space/pool.ts";
import { SpaceLookup, Space, SpaceDatabase, SocketRegistry, SpaceRequest } from "../space/index.ts";
import { TelemetryScope } from "@destack/telemetry";
import { MachineError } from "../error/index.ts";
import { OriginView } from "../gateway/view.ts";

/** How long the machine's and its spaces' services drain accepted requests at a stop. */
export const DRAIN_TIMEOUT_MILLISECONDS = 10000;

/** Maximum time the startup sandbox probe may run before readiness reports down. */
const SANDBOX_CHECK_TIMEOUT_MILLISECONDS = 15_000;

/** The exports a machine imports into its process. */
export const MACHINE_IMPORTS = [SERVER_EXPORT, VIEW_EXPORT] as const;

/** The origin this machine calls its own spaces at, through itself, not the network. */
const OWN_MACHINE = "http://machine.invalid";

/** How long this machine's own calls as itself to its spaces last: a minute, one call's latency. */
const MACHINE_CALL_MILLISECONDS = 60_000;

/** The name prefix of a space's identifier, which its schema in a cluster is named by. */
const SPACE_PREFIX = "space-";

/** The directory below the spaces' directory with each space's blobs in a directory of its own. */
const BLOBS_DIRECTORY = "blobs";

/** What a machine serves its spaces with: its public and its private fields. */
export type MachineOptions = Pick<
    Machine,
    | "id"
    | "environment"
    | "identity"
    | "keyring"
    | "database"
    | "schema"
    | "databases"
    | "data"
    | "providers"
    | "connectors"
    | "socketRegistry"
    | "builds"
    | "roles"
    | "isEnforcingEntitlements"
    | "isServingHostnames"
    | "domain"
    | "runtime"
    | "import"
    | "endpoint"
    | "authenticate"
    | "authorizeSpace"
> & {
    /** Hand an instance's socket event to its runtime. */
    readonly instances: SocketDelivery;
    /** The object types each image declares, shared by the machines of one process. */
    readonly types: Cache<readonly ObjectType[]>;
    /** Open the memory of the instances this machine runs in its process, by partition. */
    readonly memory: (partition: string | undefined) => EphemeralHost;
    /** Read the machine's enrollment, through a controller's view when given. */
    readonly enrollment: (view?: Pick<Snapshot, "read">) => Promise<MachineEnrollment | undefined>;
    /** Serve the machine's own partition while it serves, absent for a machine without one. */
    readonly partition?: () => Promise<AsyncDisposable>;
    /** Read what the machine reports beside its version and runtimes, at each report. */
    readonly describe: () => Promise<
        Omit<MethodInput<typeof accountObject.machine, "report">, "id" | "version" | "runtimes">
    >;
    /** The releases the machine ships, whose manifests its registry answers before any forge's. */
    readonly distribution: Distribution;
    /** The handles of the accounts whose releases run in isolates that all spaces share. */
    readonly publishers: readonly string[];
    /** The Destack version the machine runs. */
    readonly destack: Version;
    /** How this machine activates spaces: on-demand (scale-to-zero) or eager (always-on). */
    readonly activation?: ActivationPolicy;
    /** Optional regional bucket storing space databases, blobs, buckets and Git data. */
    readonly bucket?: Bucket;
    /** Whether workload network egress is restricted to public addresses only. */
    readonly isPublicOnly: boolean;
    /** The relay a personal machine tunnels through while enrolled, absent for none. */
    readonly tunnel?: {
        /** The relay's tunnel URL, its account region's relay's when absent. */
        readonly url?: string;
        /** Answer a request for one of the machine's names. */
        readonly fetch: (request: Request) => Promise<Response>;
        /** Learn that the tunnel opened, or ended and dials again. */
        readonly changed: (status: TunnelStatus) => void;
    };
};

/** Options for opening a machine with its space databases, Git, mail, sockets and alarms. */
export type MachineOpenOptions = Omit<
    MachineOptions,
    "schema" | "databases" | "providers" | "connectors" | "socketRegistry" | "environment"
> & {
    /** The host environment: clock, crypto, files, process, host and server. */
    readonly environment: Environment<"files" | "process" | "host" | "server" | "workers">;
    /** Where the spaces' databases live: SQLite files below `data`, or a Postgres cluster URL. */
    readonly databases: "files" | URL;
    /** The transport the spaces' mail goes out through. */
    readonly mail: Connector<MailTransport>;
    /** Migrated SQLite templates by migration stamp, reused across open hosts when given. */
    readonly templates?: Map<string, Promise<Uint8Array>>;
};

/** Options for serving a headless machine over HTTP until shutdown. */
export interface MachineRunOptions extends MachineOpenOptions {
    /** The interface to listen on, `127.0.0.1` by default. */
    readonly hostname?: string;
    /** The port to listen on, or `0` for an ephemeral one. */
    readonly port: number;
    /** The seconds a request may idle, the runtime's default when absent. */
    readonly idleTimeout?: number;
    /** External abort signal requesting shutdown alongside SIGINT and SIGTERM. */
    readonly signal?: AbortSignal;
    /** Optional follow loop driven while the machine runs. */
    readonly follow?: (machine: Machine, signal: AbortSignal) => Promise<void>;
    /** Publish the listening URL once the server accepts requests. */
    readonly ready?: (address: URL) => Promise<void> | void;
}

/** The enrollment of a self-hosted machine, as the approving person submits it. */
type SelfEnrollment = Extract<Enrollment, { readonly kind: "self" }>;

/** A machine: its standing at the universe, the storage of its spaces, and the spaces it serves. */
export class Machine implements AsyncDisposable {
    /** The universe's types a machine follows: the directory's, identities and assignments. */
    static readonly follows: readonly ObjectType[] = [
        ...Directory.objects,
        ...accountObject.Identity.objects,
        accountObject.assignment,
    ];

    /** The universe's tables a machine replicates: the ones of the types it follows. */
    static readonly replicated: readonly Table[] = Machine.follows.map((type) => type.table);

    /** Spaces open on this machine, cleared on clean close so crash recovery re-opens them. */
    static readonly openTable = defineTable("machine_open", {
        /** The open space. */
        spaceId: text("space_id").primaryKey(),
    });

    /** Local space followers and their last delivered sequence for closed-follower waking. */
    static readonly followerTable = defineTable("machine_follower", {
        /** The source space being followed. */
        sourceSpaceId: text("source_space_id").primaryKey(),
        /** The local follower space. */
        followerSpaceId: text("follower_space_id").primaryKey(),
        /** The subscription name. */
        name: text("name").primaryKey(),
        /** The last source log sequence delivered to this follower. */
        deliveredSequence: integer("delivered_sequence").notNull(),
    });

    /** The machine. */
    readonly id: Identifier<"machine">;
    /** The clock, files and network the machine runs with. */
    readonly environment: Environment<"files" | "server" | "workers">;
    /** The verifier of the universe's and the spaces' tokens, by the directory replica's keys. */
    readonly verifier: TokenVerifier;
    /** The machine package's spans and durations, which its spaces, gateway and runtimes share. */
    readonly scope: TelemetryScope;
    /** The identity the machine proves with the key the universe enrolled. */
    readonly identity: MachineKey;
    /** This machine's credential, which reads its enrollment at each call. */
    readonly credential: Credential;
    /** The machine's root keys, wrapping vault and space keys. */
    readonly keyring: Keyring;
    /** The machine's own database, with its replicas. */
    readonly database: DatabaseConnection;
    /** The machine's replica of the universe's directory. */
    readonly directory: Directory;
    /** The schema every space stores before its installations. */
    readonly schema: SpaceDatabase;
    /** The databases of the spaces and their installations, as SQLite files or schemas. */
    readonly databases: DatabaseCluster;
    /** The directory below which each space's blobs, buckets, Git repositories and trees live. */
    readonly data: string;
    /** Optional regional bucket storing space databases, blobs, buckets and Git data. */
    readonly bucket?: Bucket;
    /** The machine-wide providers of the spaces' resources: databases, Git and mail. */
    readonly providers: readonly (SpaceProvider | StoreProvider)[];
    /** The machine-wide connectors of the spaces' Git storages and mail. */
    readonly connectors: readonly Connector[];
    /** The live sockets of the machine's spaces in memory. */
    readonly socketRegistry: SocketRegistry;
    /** Shared OpenAPI schema conversion cache across all spaces on this machine. */
    readonly schemas: OpenApiSchemaCache = new WeakMap();
    /** The builds the machine runs: pulled releases and copies of its spaces' builds. */
    readonly builds: BuildStore;
    /** The machine's build, release, image, type and bundle cache. */
    readonly cache: BuildCache;
    /** The pool managing active spaces on this machine. */
    readonly pool: SpacePool<Space>;
    /** Active runner jobs per space on this machine. */
    readonly #runningJobs = new Map<Identifier<"space">, number>();
    /** The roles the machine serves: hosting spaces, running placed steps, or both. */
    readonly roles: readonly accountObject.MachineRole[];
    /** Whether the machine hosts spaces. */
    get isHost(): boolean {
        return this.roles.includes("host");
    }
    /** Whether the machine runs placed steps and builds. */
    get isRunner(): boolean {
        return this.roles.includes("runner");
    }
    /** Whether the machine checks its spaces' use against their accounts' entitlements. */
    readonly isEnforcingEntitlements: boolean;
    /** Whether the machine serves requests for its spaces' accounts' own hostnames. */
    readonly isServingHostnames: boolean;
    /** Whether workload network egress is restricted to public addresses only. */
    readonly isPublicOnly: boolean;
    /** The runtime running the spaces' instances. */
    readonly runtime: Runtime;
    /** The open WebSockets of the machine's spaces, instances and bridges. */
    readonly sockets: SocketHost;
    /** The sockets this machine forwards to other origins, kept at its host. */
    readonly bridge: SocketBridge;
    /** Schedule wake-ups for evicted spaces' due controller keys. */
    readonly alarm: MachineAlarm;
    /** Resources opened by Machine.open, disposed when the machine disposes. */
    readonly #lifetime = new AsyncDisposableStack();
    /** Import an export of an image's root into the machine's process, absent for none. */
    readonly import: (image: Digest, subpath: string) => Promise<unknown>;
    /** The releases the machine ships with it, some of them builtins it runs in its process. */
    readonly distribution: Distribution;
    /** Open the memory of the instances it runs in its process. */
    readonly memory: MachineOptions["memory"];
    /** The region's relay this machine hosts, started on first use, absent where it hosts none. */
    readonly #relay = new Once<ProcessRelay | undefined>();
    /** Its universe's identifier, read from the issuer's metadata once. */
    readonly #universeId = new Once<Identifier<"universe">>();
    /** The URL the machine answers at: a managed machine's declared origin, else its local one. */
    readonly endpoint: string;
    /** The origin the machine answers at: its endpoint, else its relayed name once renewed. */
    #origin: string;
    /** The domain of the installation origins the machine's own host names answer. */
    readonly domain: string;
    /** Verify a caller of a package the machine serves, none for a call without a credential. */
    readonly authenticate: (
        request: Request,
        audience: PackageId,
        partition?: PartitionId,
        resource?: string | readonly string[],
    ) => Promise<Authentication | undefined>;
    /** Enforce the host's requirements on a call to a space's packages. */
    readonly authorizeSpace: (call: ProcedureContext<RequestContext>) => Promise<void>;
    /** The Destack version the machine runs. */
    readonly destack: Version;
    /** The relay a personal machine tunnels through, absent when peers call its origin. */
    readonly #tunnel: MachineOptions["tunnel"];
    /** Read this machine's enrollment as its record states it, valid or not. */
    readonly #readEnrollment: MachineOptions["enrollment"];
    /** Serve the machine's own partition while it serves. */
    readonly #partition: MachineOptions["partition"];
    /** Read what the machine reports beside its version and runtimes. */
    readonly #describe: MachineOptions["describe"];
    /** The connections to packages of the machines serving spaces, by package and space. */
    readonly #connections = new Map<string, ObjectConnection>();
    /** The connection to the account package at each universe origin, shared across spaces. */
    readonly #universeConnections = new Map<string, ObjectConnection>();
    /** Settles once the machine's own job read an enrollment, renewed when it drains. */
    #enrolling = Promise.withResolvers<void>();
    /** Whether the machine started its spaces since it last drained. */
    #isSynced = false;
    /** Whether the machine serves its spaces, and why not. */
    readonly health: Health;
    /** The requests the machine's installations serve, the bytes they move and their CPU time. */
    readonly traffic = new Traffic();
    /** Machine-wide concurrency semaphore bounding simultaneous base archive compressions. */
    readonly archiveSemaphore = new Semaphore(2);
    /** Milliseconds since epoch of the last confirmed contact with the universe directory. */
    #lastUniverseContactAt = 0;
    /** Readiness of the Linux server's sandbox startup probe. */
    #sandboxState: HealthState;

    /** Milliseconds since epoch of the last confirmed contact with the universe directory. */
    get lastUniverseContactAt(): number {
        return this.#lastUniverseContactAt;
    }

    /** Compute the age in seconds of the oldest unarchived dirty space, or 0 when all are clean. */
    async oldestArchiveAgeSeconds(): Promise<number> {
        // scan all active spaces in the pool for the earliest unarchived dirty timestamp
        let oldest: number | undefined;
        for (const space of await this.pool.list()) {
            const dirtyAt = space.oldestArchiveDirtyAt();
            if (dirtyAt !== undefined && (oldest === undefined || dirtyAt < oldest)) {
                oldest = dirtyAt;
            }
        }
        if (oldest === undefined) {
            return 0;
        }

        return Math.max(0, (this.environment.clock.now() - oldest) / 1000);
    }

    /** Open a machine with its space databases, Git, mail, sockets and persistent space alarms. */
    static async open(options: MachineOpenOptions): Promise<Machine> {
        const { environment, data, mail, templates } = options;
        const lifetime = new AsyncDisposableStack();
        try {
            // open the spaces' databases as SQLite files or Postgres schemas, with Git and mail providers
            const databases: DatabaseCluster =
                options.databases === "files"
                    ? new SqliteDatabaseHost(
                          pathToFileURL(`${data}/`),
                          environment,
                          templates,
                          options.bucket === undefined ? "automatic" : "manual",
                      )
                    : new PostgresDatabaseHost(options.databases, environment);
            lifetime.use(databases);
            const gitDirectory = join(data, "git");
            const providers = [
                databaseProvider(databases, stackObject.database),
                gitProvider(gitDirectory, gitStorage, environment),
                mailProvider(mail.code, stackObject.mail),
            ];
            const connectors = [
                GitStorage.connector(gitDirectory, environment, options.bucket),
                mail,
            ];
            const spaceSchema = SpaceDatabase.declare();

            // store the spaces' live sockets and ephemeral objects in memory
            const socketRegistry = lifetime.use(
                await SocketRegistry.open({
                    scope: options.id,
                    objects: spaceSchema.ephemeral,
                    environment,
                    tracker: new Tracker(environment, undefined),
                    memory: (tables) =>
                        connectBunSqlite(":memory:", tables, {
                            environment,
                            ...(templates === undefined ? {} : { images: templates }),
                        }),
                }),
            );

            // construct the machine and transfer ownership of opened stores to it
            const machine: Machine = new Machine({
                ...options,
                schema: spaceSchema,
                databases,
                providers,
                connectors,
                socketRegistry,
            });
            machine.#lifetime.use(lifetime.move());

            return machine;
        } catch (error) {
            await lifetime.disposeAsync();
            throw error;
        }
    }

    /** Dispose stores opened by Machine.open. */
    async [Symbol.asyncDispose](): Promise<void> {
        await this.#lifetime.disposeAsync();
    }

    /** Open a machine and serve it over HTTP until shutdown, draining all spaces on SIGTERM. */
    static async run(options: MachineRunOptions): Promise<void> {
        // open the machine on-demand by default so boot opens zero spaces
        await using stack = new AsyncDisposableStack();
        const machine = stack.use(
            await Machine.open({
                ...options,
                activation: options.activation ?? {
                    kind: "on-demand",
                    idleMilliseconds: DEFAULT_IDLE_MILLISECONDS,
                },
            }),
        );
        const followingSignal = new AbortController();
        const following = options.follow?.(machine, followingSignal.signal);

        // serve HTTP until shutdown, draining every space on close
        await serveProcess({
            endpoints: [
                {
                    hostname: options.hostname ?? "127.0.0.1",
                    port: options.port,
                    fetch: (request) => machine.serve(request),
                    sockets: machine.sockets,
                    ...(options.idleTimeout === undefined
                        ? {}
                        : { idleTimeout: options.idleTimeout }),
                },
            ],
            environment: options.environment,
            ...(options.signal === undefined ? {} : { signal: options.signal }),
            ready: async ([address]) => {
                if (address !== undefined) {
                    await options.ready?.(address);
                }
            },
            close: async () => {
                // stop follow, drain every open space in parallel, and dispose owned stores
                followingSignal.abort();
                await machine.drain();
                await following?.catch(() => {});
                await stack.disposeAsync();
            },
        });
    }

    /** Create the cache of the object types images declare, which machines of one process share. */
    static typeCache(
        telemetry: Pick<Telemetry, "meters" | "finalizers">,
    ): Cache<readonly ObjectType[]> {
        return BuildCache.typeCache(telemetry);
    }

    /** Serve spaces with a machine's identity, its storage and its runtimes. */
    constructor(options: MachineOptions) {
        // set the machine's identity and its storage
        this.id = options.id;
        this.health = new Health(options.id, options.environment.telemetry);
        this.health.set("starting", "it has not read its enrollment yet");
        this.environment = options.environment;
        this.scope = TelemetryScope.of(import.meta.destack.package, options.environment.telemetry);
        this.identity = options.identity;
        this.keyring = options.keyring;
        this.database = options.database;
        this.directory = new Directory(options.database.snapshot());
        this.credential = {
            authorize: async (request, audience, binding) =>
                await this.authorize(audience, binding)(request),
        };
        this.verifier = Identity.verifier(
            options.database.snapshot(),
            async () => (await this.universe()).issuer,
            options.environment,
        );

        // set the spaces' stores, the builds and what the machine builds and enforces
        this.schema = options.schema;
        this.databases = options.databases;
        this.data = options.data;
        if (options.bucket !== undefined) {
            this.bucket = options.bucket;
        }
        this.providers = options.providers;
        this.connectors = options.connectors;
        this.socketRegistry = options.socketRegistry;
        this.builds = options.builds;
        this.roles = options.roles;
        this.isEnforcingEntitlements = options.isEnforcingEntitlements;
        this.isServingHostnames = options.isServingHostnames;
        this.isPublicOnly = options.isPublicOnly;
        this.#sandboxState =
            this.isPublicOnly && options.runtime.checkSandbox !== undefined
                ? { status: "starting", reason: "it checks the sandbox" }
                : { status: "up", reason: "sandbox check is not required" };

        // set the runtime and what the machine serves with it
        this.runtime = options.runtime;
        const { instances } = options;
        this.sockets = new SocketHost(
            (instance, path, request) => this.#deliver(instance, path, request, instances),
            options.environment.telemetry,
        );
        this.bridge = new SocketBridge(this.sockets, options.environment);
        this.alarm = new MachineAlarm({
            database: options.database,
            environment: options.environment,
            wake: async (spaceId) => {
                await this.pool.activate(spaceId);
            },
            capture: (error, spaceId) => {
                // ignore expected shutdown refusals and unplaced volumes already reported by the pool
                if (this.health.status !== "up" && ObjectError.is(error, "SERVER_UNAVAILABLE")) {
                    return;
                }
                if (spaceId !== undefined && this.pool.isUnplaced(spaceId)) {
                    return;
                }
                this.#capture(error);
            },
        });
        this.import = options.import;
        this.memory = options.memory;
        this.distribution = options.distribution;

        // set where peers call the machine and how it verifies and reports
        this.endpoint = options.endpoint;
        this.#origin = options.endpoint;
        this.domain = options.domain;
        this.authenticate = options.authenticate;
        this.authorizeSpace = options.authorizeSpace;
        this.destack = options.destack;
        this.#tunnel = options.tunnel;
        this.#readEnrollment = options.enrollment;
        this.#partition = options.partition;
        this.#describe = options.describe;

        // create the shared build cache and space partition host
        this.cache = new BuildCache({
            store: this.builds,
            distribution: this.distribution,
            targets: packageRuntime.RUNTIMES,
            destack: this.destack,
            types: options.types,
            scope: this.scope,
            directory: this.directory,
            publishers: options.publishers,
            now: () => this.clock.now(),
            importModule: (image, subpath) => this.import(image, subpath),
            session: () => this.session(),
            fetch: (packageId, binding) => this.fetch(packageId, binding),
        });
        this.pool = new SpacePool({
            machineId: this.id,
            health: this.health,
            list: () => this.listSpaces(),
            policy:
                options.activation ??
                (options.bucket === undefined
                    ? { kind: "on-demand" }
                    : {
                          kind: "on-demand",
                          idleMilliseconds: DEFAULT_IDLE_MILLISECONDS,
                      }),
            open: (space) => Space.open(this, space),
            recover: () => this.openSpaces(),
            wake: (spaces) => this.alarm.sync(spaces),
            drop: (space) => this.alarm.drop(space),
            retry: (space) => this.alarm.retry(space),
            evicted: (space) => this.alarm.evicted(space),
            prune: (stored) => this.cache.prune(stored),
            unplaced: (spaces) =>
                this.scope.log.warn("destack.space.unplaced", { "destack.space.ids": [...spaces] }),
            capture: (error) => this.#capture(error),
            now: () => this.clock.now(),
        });
    }

    /** List the spaces whose own databases this machine keeps. */
    async listSpaces(): Promise<readonly Identifier<"space">[]> {
        const scopes = await this.databases.scopes(SPACE_PREFIX);

        return scopes.map((scope) => schema.identifier("space").parse(scope));
    }

    /** Record a space as open so an unclean exit re-opens it on startup. */
    async recordOpen(spaceId: Identifier<"space">): Promise<void> {
        await this.database.transaction(async (transaction) => {
            await transaction
                .insert(Machine.openTable)
                .values({ spaceId })
                .onConflictDoNothing({ target: Machine.openTable.spaceId });
        });
    }

    /** Clear a space's open record after a clean close or deletion. */
    async recordClosed(spaceId: Identifier<"space">): Promise<void> {
        await this.database.transaction(async (transaction) => {
            await transaction
                .delete(Machine.openTable)
                .where(eq(Machine.openTable.spaceId, spaceId));
        });
    }

    /** List spaces that were open when the previous process ended uncleanly. */
    async openSpaces(): Promise<readonly Identifier<"space">[]> {
        const rows = await this.database
            .select({ spaceId: Machine.openTable.spaceId })
            .from(Machine.openTable);

        return rows.map((row) => schema.identifier("space").parse(row.spaceId));
    }

    /** Record the latest sequence a local follower space received from a local source space. */
    async recordFollowerDelivery(
        sourceSpaceId: Identifier<"space">,
        followerSpaceId: Identifier<"space">,
        name: string,
        deliveredSequence: number,
    ): Promise<void> {
        await this.database.transaction(async (transaction) => {
            await transaction
                .insert(Machine.followerTable)
                .values({
                    sourceSpaceId,
                    followerSpaceId,
                    name,
                    deliveredSequence,
                })
                .onConflictDoUpdate({
                    target: [
                        Machine.followerTable.sourceSpaceId,
                        Machine.followerTable.followerSpaceId,
                        Machine.followerTable.name,
                    ],
                    set: { deliveredSequence },
                });
        });
    }

    /** Report whether a job is currently running on this machine for a space. */
    isRunningJob(spaceId: Identifier<"space">): boolean {
        return (this.#runningJobs.get(spaceId) ?? 0) > 0;
    }

    /** Track a running job for a space until its release callback is called. */
    trackRunningJob(spaceId: Identifier<"space">): () => void {
        this.#runningJobs.set(spaceId, (this.#runningJobs.get(spaceId) ?? 0) + 1);
        let isReleased = false;

        return () => {
            if (isReleased) {
                return;
            }
            isReleased = true;
            const remaining = (this.#runningJobs.get(spaceId) ?? 1) - 1;
            if (remaining <= 0) {
                this.#runningJobs.delete(spaceId);
            } else {
                this.#runningJobs.set(spaceId, remaining);
            }
        };
    }

    /** Report whether any local follower of a space lags behind a sequence. */
    async hasBehindFollowers(
        sourceSpaceId: Identifier<"space">,
        sequence: number,
    ): Promise<boolean> {
        return (await this.#behindFollowers(sourceSpaceId, sequence)).size > 0;
    }

    /** Wake closed local followers behind a sequence. */
    async wakeBehindFollowers(sourceSpaceId: Identifier<"space">, sequence: number): Promise<void> {
        // activate closed behind followers on this machine without blocking the caller
        const behind = await this.#behindFollowers(sourceSpaceId, sequence);
        for (const followerId of behind) {
            if (this.pool.get(followerId) === undefined && this.health.status === "up") {
                this.pool.activate(followerId).catch((error: unknown) => this.#capture(error));
            }
        }
    }

    /** Remove follower delivery rows for a space that left or was deleted. */
    async deleteSpaceFollowers(space: Identifier<"space">): Promise<void> {
        await this.database.transaction(async (transaction) => {
            await transaction
                .delete(Machine.followerTable)
                .where(
                    or(
                        eq(Machine.followerTable.followerSpaceId, space),
                        eq(Machine.followerTable.sourceSpaceId, space),
                    ),
                );
        });
    }

    /** Prune follower delivery rows whose subscriptions ended on a follower space. */
    async pruneFollowers(
        followerSpaceId: Identifier<"space">,
        active: ReadonlySet<string>,
    ): Promise<void> {
        // load recorded follows for this follower and delete those no longer active
        const rows = await this.database
            .select({
                sourceSpaceId: Machine.followerTable.sourceSpaceId,
                name: Machine.followerTable.name,
            })
            .from(Machine.followerTable)
            .where(eq(Machine.followerTable.followerSpaceId, followerSpaceId));
        const stale = rows.filter((row) => !active.has(`${row.sourceSpaceId}:${row.name}`));
        if (stale.length === 0) {
            return;
        }
        await this.database.transaction(async (transaction) => {
            for (const row of stale) {
                await transaction
                    .delete(Machine.followerTable)
                    .where(
                        and(
                            eq(Machine.followerTable.sourceSpaceId, row.sourceSpaceId),
                            eq(Machine.followerTable.followerSpaceId, followerSpaceId),
                            eq(Machine.followerTable.name, row.name),
                        ),
                    );
            }
        });
    }

    /** Find local followers of a space whose delivered sequence lags behind `sequence`. */
    async #behindFollowers(
        sourceSpaceId: Identifier<"space">,
        sequence: number,
    ): Promise<Set<Identifier<"space">>> {
        // collect local followers that lag behind the source sequence
        const rows = await this.database
            .select()
            .from(Machine.followerTable)
            .where(eq(Machine.followerTable.sourceSpaceId, sourceSpaceId));
        const behind = new Set<Identifier<"space">>();
        for (const row of rows) {
            if (row.deliveredSequence < sequence) {
                behind.add(schema.identifier("space").parse(row.followerSpaceId));
            }
        }

        return behind;
    }

    /** Delete a closed space's alarm, own database and blobs. */
    async deleteSpace(space: Identifier<"space">): Promise<void> {
        // clear any persisted wake-up and follower rows so deleted spaces never linger
        await this.alarm.delete(space);
        await this.deleteSpaceFollowers(space);

        // drop the space's own database and its folder, its other databases dropped by their providers before
        const { files } = this.environment;
        await this.databases.drop(this.databases.reference(space, space));
        await files.remove(join(this.data, space), { recursive: true, force: true });

        // delete its blobs
        await files.remove(join(this.data, BLOBS_DIRECTORY, space), {
            recursive: true,
            force: true,
        });
    }

    /** Locate a space's own folder below the machine's data directory. */
    spaceDirectory(space: Identifier<"space">): string {
        return join(this.data, space);
    }

    /** Locate a space's blobs directory below the machine's data directory. */
    spaceBlobsDirectory(space: Identifier<"space">): string {
        return join(this.data, BLOBS_DIRECTORY, space);
    }

    /** Capture a failure no request answers, as escaping the machine's background work. */
    #capture(error: unknown): void {
        this.scope.captureException(error, { isEscaped: true });
    }

    /** Follow the directory, the identities and a machine's own placements from the universe. */
    static shapes(machineId: Identifier<"machine">): readonly Shape[] {
        const { assignment } = accountObject;

        return [
            Directory.shape(),
            accountObject.Identity.shape(),
            {
                scope: Scope.universe.id,
                queries: [assignment.query({ where: { machine: { id: machineId } } })],
            },
        ];
    }

    /** The clock the machine runs at. */
    get clock(): Environment["clock"] {
        return this.environment.clock;
    }

    /** Describe the machine for its installations' deploy inputs. */
    describe(): stackObject.InstallationMachine {
        return {
            runtimes: [this.runtime.name],
            isEnforcingEntitlements: this.isEnforcingEntitlements,
        };
    }

    /** The toolchain the space's builds here rely on: the Destack version it runs and its layer. */
    get toolchain(): Pick<BuildKey, "destack" | "layer"> {
        return { destack: this.destack, layer: this.builds.layer.digest ?? null };
    }

    // standing at the universe

    /** Wait until this machine's own job read an enrollment, or until aborted. */
    async #waitEnrolled(signal: AbortSignal): Promise<void> {
        await abortable(this.#enrolling.promise, signal);
    }

    /** Read this machine's enrollment for an action, refusing it unenrolled or revoked. */
    async enrolled(action: string): Promise<MachineEnrollment> {
        const enrollment = await this.#enrollment();
        if (enrollment === undefined) {
            throw MachineError.unenrolled(action);
        }

        return enrollment;
    }

    /** Refuse work for a non-operator of this machine, in a space the machine does not serve. */
    async consent(
        subject: Subject,
        spaceId: Identifier<"space">,
        store: Pick<ObjectStore, "authorizer" | "database" | "waitAccess">,
        signal: AbortSignal,
    ): Promise<void> {
        // wait until the machine is up
        await this.health.waitUp(signal);

        // consent to any work in a space this machine serves
        const served = await this.directory.snapshot
            .read(placement.table)
            .findFirst({ where: { space: { id: spaceId }, machine: { id: this.id } } });
        if (served !== undefined) {
            return;
        }

        // wait for the access replicas of the machine's chain
        const { accountId } = await this.enrolled("running work");
        const { machine } = accountObject;
        const target = machine.reference(accountId, this.id);
        const scope = store.authorizer.chain.governingScope(target);
        await store.waitAccess(scope, subject, signal);

        // refuse a subject who does not operate this machine
        const isOperator = await store.authorizer.permits(
            store.database.snapshot(),
            subject,
            machine.permission("operate"),
            target,
            this.clock.now(),
        );
        if (!isOperator) {
            throw MachineError.of(
                "RUNNER_DENIED",
                `work in space '${spaceId}' is forbidden: ${subject.type} '${subject.scope}/${subject.id}' cannot operate machine '${this.id}'`,
            );
        }
    }

    /** Read the npm address of its universe, which serves the universe's Destack packages. */
    async npm(): Promise<string> {
        const enrollment = await this.enrolled("resolving Destack packages");

        return `${UniverseOrigin.npm(enrollment.universe.origin, await this.universeId())}/`;
    }

    /** Read its universe's identifier from the issuer's metadata, once. */
    universeId(): Promise<Identifier<"universe">> {
        return this.#universeId.get(async () => {
            // ask the issuer this machine enrolled with
            const enrollment = await this.enrolled("reading the universe's identifier");
            const send: Fetch = (request) => this.send(request);
            const issuer = new Issuer(
                Machine.#issuer(enrollment),
                send,
                this.environment,
                new Bookmark(),
            );

            return await issuer.universeId();
        });
    }

    /** Report whether this machine is enrolled. */
    async isEnrolled(): Promise<boolean> {
        return (await this.#enrollment()) !== undefined;
    }

    /** Read the SKU rating each meter of this machine's spaces, as its universe declares. */
    async rates(): Promise<ReadonlyMap<string, string>> {
        // read the machine's own replicated row, which arrived before it serves any space
        const [row] = await this.database
            .select({ rates: accountObject.machine.table.rates })
            .from(accountObject.machine.table)
            .where(eq(accountObject.machine.table.id, this.id));
        const { rates } = present(row, `the replica of machine '${this.id}'`);

        return new Map(Object.entries(rates));
    }

    /** Read the universe this machine enrolled at. */
    async universe(): Promise<UniverseOrigin> {
        return UniverseOrigin.of((await this.enrolled("serving spaces")).universe);
    }

    /** Wait until the directory replica is a complete snapshot, as informers sync caches. */
    async synced(signal: AbortSignal): Promise<void> {
        await Shape.ready(this.database, Directory.shape(), Directory.objects, signal);
    }

    /** Open this machine's session at the universe of its enrollment. */
    async session(): Promise<Session> {
        return this.#session(await this.enrolled("calling packages"));
    }

    /** Open the registry of this machine's spaces' identities at the universe. */
    async identities(): Promise<IdentityRegistry> {
        return IdentityRegistry.client((await this.session()).client(accountPackage));
    }

    /** Create a fetch calling a package as this machine, in a space when given. */
    fetch(audience: PackageId, binding: Pick<TokenBinding, "partition"> = {}): Fetch {
        return async (request) => (await this.session()).fetch(audience, binding)(request);
    }

    /** Add this machine's token for a package to a request, such as a connection's upgrade. */
    authorize(
        audience: PackageId,
        binding: Pick<TokenBinding, "partition"> = {},
    ): (request: Request) => Promise<Request> {
        return async (request) => {
            const enrollment = await this.enrolled("calling packages");
            const send: Fetch = (sent) => this.send(sent);

            return this.identity
                .at(Machine.#issuer(enrollment), send)
                .authorize(request, audience, binding);
        };
    }

    /** Hand a socket event the machine's host keeps to its space, bridge or instance. */
    async #deliver(
        instance: string,
        path: string,
        request: RequestInit & { readonly headers: Record<string, string> },
        instances: SocketDelivery,
    ): Promise<Response> {
        // hand a space store's event to the space in this process, a refusal closing the socket
        const spaceId = schema.identifier("space").safeParse(instance);
        if (spaceId.success) {
            try {
                const space = await this.space(spaceId.data);
                await space.receive(new Request(`http://space${path}`, request));

                return new Response(null, { status: 204 });
            } catch (error) {
                return CallError.response(error, this.environment.telemetry);
            }
        }
        // pass a forwarded socket's event on to the other end of its bridge
        else if (SocketBridge.is(instance)) {
            const bridge = this.bridge;
            await bridge.receive(instance, new Request(`http://bridge${path}`, request));

            return new Response(null, { status: 204 });
        }
        // hand a tunnel's event to the relay running here, a refusal closing the socket once it stopped
        else if (Tunnel.isPartition(instance)) {
            const relay = await this.#relay.current();
            if (relay === undefined) {
                const stopped = `'${this.id}' is unavailable: its relay stopped`;

                return CallError.response(
                    MachineError.of("MACHINE_UNAVAILABLE", stopped),
                    this.environment.telemetry,
                );
            }
            await relay.receive(instance, new Request(`http://relay${path}`, request));

            return new Response(null, { status: 204 });
        }
        // hand an instance's to the runtime running it
        else {
            return instances(instance, path, request);
        }
    }

    /** Send a request to another origin as it is, with a connection call's client certificate. */
    send(request: Request, options?: FetchOptions): Promise<Response> {
        // forward a WebSocket upgrade through a bridge, else send the request
        if (WebSocketUpgrade.of(request) !== undefined) {
            return this.bridge.forward(request);
        }

        return this.environment.network.fetch(request, options);
    }

    /** Send an OTLP export into the telemetry of the owner's home, as this machine bound to it. */
    async observe(request: Request): Promise<Response> {
        // locate the owner's home and send as this machine bound to it, below the path
        const home = await this.home();
        const { url } = await this.directory.locate(home, this.clock.now());
        const { pathname } = new URL(request.url);
        const send = this.fetch(installationPackage.id, { partition: home });

        return send(new Request(`${SpaceMount.url(url, home)}${pathname}`, request));
    }

    /** Read the home of this machine's account. */
    async home(): Promise<Identifier<"space">> {
        const enrollment = await this.enrolled("reading its owner");

        return accountObject.Account.home(enrollment.accountId);
    }

    /** Announce what this machine runs to its account, unless its record matches. */
    async announce(signal: AbortSignal): Promise<void> {
        // describe what the machine runs
        const enrollment = await this.enrolled("reporting telemetry");
        const report = {
            version: this.destack,
            runtimes: [this.runtime.name],
            ...(await this.#describe()),
        };

        // skip a report the record matches
        await this.synced(signal);
        const row = await this.database
            .snapshot()
            .read(accountObject.machine.table)
            .findFirst({ where: { id: this.id } });
        if (row !== undefined && accountObject.Machine.isReported(row, report)) {
            return;
        }

        // report it otherwise
        await this.#session(enrollment)
            .client(accountPackage)
            .machine.report({ accountId: enrollment.accountId, id: this.id, ...report });
        this.#lastUniverseContactAt = this.clock.now();
    }

    /** Read this machine's record in its account. */
    async record() {
        const enrollment = await this.enrolled("reading its record");

        return await this.#session(enrollment)
            .client(accountPackage)
            .machine.get({ scope: enrollment.accountId, id: this.id });
    }

    /** Host an account's spaces on this machine. */
    async host(account: Identifier<"account">): Promise<void> {
        const enrollment = await this.enrolled("hosting an account");
        await this.#session(enrollment)
            .client(accountPackage)
            .machine.host({ accountId: enrollment.accountId, id: this.id, account });
    }

    /** Enroll this machine under an account as a self-hosted machine with a new key. */
    enroll(
        accounts: ObjectClient<ObjectsOf<typeof accountPackage>>,
        universe: UniverseOrigin,
        input: Omit<SelfEnrollment, "requestId" | "kind">,
    ): Promise<MachineEnrollment> {
        // enroll the machine in its span
        return this.scope.span("destack.machine.enroll", {}, async () => {
            // skip enrollment for an active key
            const { accountId, ...enrollment } = input;
            const enrolled: MachineEnrollment = {
                kind: "self",
                universe: universe.toJSON(),
                accountId: schema.identifier("account").parse(accountId),
                status: "enrolled",
            };
            if (await this.identity.isActive(universe.issuer, (request) => this.send(request))) {
                return enrolled;
            }

            // enroll through the approving person's client with a new key
            await this.identity.enroll(accounts, {
                ...enrollment,
                roles: enrollment.roles ?? [...this.roles],
                accountId: enrolled.accountId,
                kind: "self",
            });

            return enrolled;
        });
    }

    /** Drain the machine: refuse requests, pause its follows, close its spaces and connections. */
    drain(): Promise<void> {
        return this.scope.span("destack.machine.drain", {}, async () => {
            // refuse requests and pause the follows
            this.health.set("draining", "it drains its spaces");
            this.#enrolling = Promise.withResolvers();
            this.#isSynced = false;

            // close every space and the hosted relay before the connections they follow through
            try {
                await this.#closeSpaces();
            } finally {
                await this.scope.span("destack.machine.relay.close", {}, async () => {
                    // stop the relay while its tunnels still take their sockets' closes, then forget it
                    await (await this.#relay.current())?.[Symbol.asyncDispose]();
                    await this.#relay.take();
                });
                this.#closeConnections();
            }
        });
    }

    /** Resume a drained machine: serve its spaces again as its enrollment and replicas declare. */
    resume(): Promise<void> {
        return this.scope.span("destack.machine.resume", {}, async () => {
            // leave draining, and resume the follows while enrolled
            this.health.set("starting", "it resumes");
            if (await this.isEnrolled()) {
                this.#enrolling.resolve();
            }

            // serve the spaces as the replicas declare
            await this.#reconcile(await this.#replicated());
        });
    }

    /** Revoke an enrollment of this machine at its universe as itself and forget its key. */
    revoke(enrollment: MachineEnrollment): Promise<void> {
        return this.scope.span("destack.machine.revoke", {}, () => this.#revoke(enrollment));
    }

    /** Revoke the drained machine: delete it at its universe and forget its key. */
    async #revoke(enrollment: MachineEnrollment): Promise<void> {
        // refuse requests as revoked
        this.health.set("down", "it is revoked");

        // delete the machine at its universe, then forget its key
        const accounts = this.#session(enrollment).client(accountPackage);
        await accounts.machine.delete({
            accountId: enrollment.accountId,
            id: this.id,
        });
        await this.identity.forget();
    }

    /** Connect to the handoff of a machine that moves a space here, at its stack package. */
    handoff(machine: Identifier<"machine">, spaceId: Identifier<"space">) {
        // hand the space off in its span
        return this.scope.span(
            "destack.machine.handoff",
            { "destack.space.id": spaceId },
            async () => {
                // call the source machine's stack package in the space, as this machine
                const fetch = this.fetch(installationPackage.id, { partition: spaceId });
                const answering = await this.directory.answering(machine, this.clock.now());
                const url = `${SpaceMount.url(answering, spaceId)}${PackageMount.path(installationPackage.id)}`;

                return TransferHandoff.connect(url, fetch, this.environment);
            },
        );
    }

    /** Read how this machine's store replicates its chain, absent before it enrolls. */
    async chain(): Promise<ChainOptions | undefined> {
        // read the enrollment, absent before the machine enrolls
        const enrollment = await this.#enrollment();
        if (enrollment === undefined) {
            return undefined;
        }

        // require the key the chain's follow proves the machine with
        await this.identity.key();

        return { kind: "home", parent: enrollment.accountId };
    }

    /**
     * Stream a followed scope's replicas: the universe's, this machine's own, or a space's.
     *
     * When `isWaking` is false, a local space with no stored database stays closed until a request
     * or move activates it.
     */
    publisher(scope: string, options?: { readonly isWaking?: boolean }): Publisher {
        // follow the universe and this machine's own chain at the account package, once enrolled
        if (scope === Scope.universe.id || scope === this.id) {
            const accounts = () => this.#accounts();
            const enrolled = (signal: AbortSignal) => this.#waitEnrolled(signal);

            return {
                stream: async function* (subscription, signal) {
                    // wait until this machine is enrolled, as it follows with its enrollment's key
                    await enrolled(signal);
                    if (signal.aborted) {
                        return;
                    }
                    yield* (await accounts()).stream(subscription, signal);
                },
                request: async (subscription) => {
                    await (await accounts()).request(subscription);
                },
            };
        }

        // follow a space at the stack package of the machine serving it, once this machine serves
        const spaceId = schema.identifier("space").parse(scope);
        const readPlacement = () => this.#placement(spaceId);
        const placed = async () => {
            const row = await readPlacement();

            return row === undefined ? undefined : JSON.stringify(row);
        };
        const moved = (from: string | undefined, signal: AbortSignal) =>
            this.database.log.waitUntil(async () => (await placed()) !== from, signal, {
                tables: [accountObject.placement.table],
            });
        const isServing = () => this.health.status === "up";
        const { health, pool } = this;
        const isOwn = (machine: Identifier<"machine">) => this.isLocal({ machine, space: spaceId });
        const connectStack = () => this.connection(installationPackage, spaceId);
        const recordDelivery = (
            followerSpaceId: Identifier<"space">,
            name: string,
            sequence: number,
        ) =>
            this.recordFollowerDelivery(spaceId, followerSpaceId, name, sequence).catch(
                (error: unknown) => this.#capture(error),
            );
        const isWaking = options?.isWaking ?? true;
        const isStored = () => this.databases.exists(this.databases.reference(spaceId, spaceId));
        const waitActiveOrMoved = async (from: string, signal: AbortSignal) => {
            // wait until the asleep local space activates or moves away, cancelling the other wait
            const group = new AbortController();
            const linked = AbortSignal.any([signal, group.signal]);
            try {
                await Promise.race([pool.waitActive(spaceId, linked), moved(from, linked)]);
            } finally {
                group.abort();
            }
        };

        return {
            wait: async (subscription, signal) => {
                // wake the space for an explicit wait position, or for an initial snapshot when waking
                if (subscription.waiting !== undefined) {
                    return;
                }
                if (subscription.after === undefined && isWaking) {
                    return;
                }

                // leave an asleep local space asleep until a request or move activates it
                while (!signal.aborted) {
                    await health.waitUp(signal);
                    const row = await readPlacement();
                    if (
                        row === undefined ||
                        !isOwn(row.machine.id) ||
                        pool.get(spaceId) !== undefined
                    ) {
                        return;
                    }
                    if (subscription.after === undefined) {
                        if (await isStored()) {
                            return;
                        }
                    } else if (pool.policy.kind !== "on-demand") {
                        return;
                    }
                    await waitActiveOrMoved(JSON.stringify(row), signal);
                }
            },
            stream: async function* (subscription, signal) {
                // follow the space where the directory places it
                let isStreamed = false;
                while (!signal.aborted) {
                    // wait until this machine serves, then read where the directory places the space
                    await health.waitUp(signal);
                    const row = await readPlacement();
                    const from = row === undefined ? undefined : JSON.stringify(row);
                    const stack = await connectStack();

                    // stream its rows, waiting out a move or a stop of this machine's serving
                    const followerSpace = schema.identifier("space").safeParse(subscription.target);
                    try {
                        for await (const page of stack.stream(subscription, signal)) {
                            isStreamed = true;
                            yield page;
                            if (
                                followerSpace.success &&
                                row !== undefined &&
                                isOwn(row.machine.id) &&
                                "position" in page &&
                                page.position !== undefined
                            ) {
                                await recordDelivery(
                                    followerSpace.data,
                                    subscription.name,
                                    page.position.sequence,
                                );
                            }
                        }
                    } catch (error) {
                        // fail on anything but a move or a stop of this machine's serving
                        const isMoved = CallError.data(error, "MISDIRECTED_REQUEST") !== undefined;
                        if (!isMoved && isServing()) {
                            throw error;
                        }

                        // wait for the next placement after a move with no pages
                        if (isMoved && !isStreamed) {
                            await moved(from, signal);
                            continue;
                        }
                    }

                    // end once pages arrived or this machine still serves
                    if (isStreamed || isServing()) {
                        return;
                    }
                }
            },
            request: async (subscription) => {
                await (await this.connection(installationPackage, spaceId)).request(subscription);
            },
        };
    }

    /** Read a space's placement row in the directory, absent when unplaced. */
    #placement(spaceId: Identifier<"space">) {
        return this.directory.snapshot
            .read(accountObject.placement.table)
            .findFirst({ where: { space: { id: spaceId } } });
    }

    /** Verify the universe's or a space's token for a package, its binding left to the caller. */
    async verify(
        request: Request,
        audience: PackageId,
        partition?: PartitionId,
        resource?: string | readonly string[],
    ): Promise<Authentication> {
        // refuse callers as unavailable while unenrolled, as tokens verify against the universe's issuer
        if ((await this.#enrollment()) === undefined) {
            throw present(this.health.refusal(), "the refusal of an unenrolled machine");
        }

        // verify the token toward the package or RFC 8707 resource
        const verified = await this.verifier.authenticate(request, {
            audience,
            partition: ANY_PARTITION,
            now: this.clock.now(),
            ...(resource === undefined ? {} : { resource }),
        });

        // place another space's caller inside its account's chain, as the space records it
        const isSpaceSigned = verified.credential.kind === SPACE_KEY;
        const space = schema.identifier("space").safeParse(partition);

        return isSpaceSigned && space.success
            ? (await this.space(space.data)).contain(verified)
            : verified;
    }

    /** Refuse a peer machine's caller whose key the directory replica no longer accepts. */
    async requirePeerActive(authentication: Authentication, signal: AbortSignal): Promise<void> {
        // require a peer machine as the subject
        const { subject } = authentication.caller;
        if (!principal.machine.is(subject)) {
            throw MachineError.of(
                "TOKEN_WITHOUT_MACHINE_UNAUTHENTICATED",
                "authentication required: missing machine",
            );
        }

        // require an enrolled machine
        if ((await this.#enrollment()) === undefined) {
            throw MachineError.unenrolled("verifying peers");
        }

        // wait for the token's watermarks
        await new ReplicaSet(this.database).waitAfter(
            authentication.credential.watermarks ?? [],
            signal,
        );

        // refuse a revoked, suspended or expired key
        await Key.requireActive(
            this.directory.snapshot,
            authentication.credential,
            this.clock.now(),
        );
    }

    // spaces

    /** Read a space's live placement directly from the universe, refusing if unreachable. */
    async livePlacement(spaceId: Identifier<"space">) {
        // look up the placement's account scope from the local directory, then read live from universe
        const [local] = await accountObject.Placement.find(this.directory.snapshot, [spaceId]);
        if (local === undefined) {
            return undefined;
        }
        const accounts = (await this.session()).client(accountPackage);

        return await accounts.placement.get({ scope: local.scope, id: local.space });
    }

    /** List the spaces it started, the closing ones too. */
    spaces(): Promise<Space[]> {
        return this.pool.list();
    }

    /** Report whether a request targets the machine's own host. */
    #isOwnHost(request: Request): boolean {
        const { hostname } = new URL(request.url);

        return hostname === new URL(this.endpoint).hostname || HostAddress.isLoopback(hostname);
    }

    /** Answer the machine's liveness and readiness probes. */
    async probe(request: Request): Promise<Response | undefined> {
        const isReadiness = new URL(request.url).pathname === "/readyz";

        return Health.probe(request, isReadiness ? await this.#readiness() : this.health.check());
    }

    /** Read whether the machine serves every space it started. */
    async #readiness(): Promise<HealthState> {
        // read the machine's own state, then whether its sandbox and spaces started
        if (this.health.status !== "up") {
            return this.health.check();
        } else if (!this.#isSynced) {
            return { status: "starting", reason: "it starts its spaces" };
        } else if (this.#sandboxState.status !== "up") {
            return this.#sandboxState;
        }

        // read each started space, none while it starts or after it failed
        const settled = await Promise.all(
            this.pool
                .entries()
                .map(async ([id, starting]): Promise<[Identifier<"space">, Space | undefined]> => [
                    id,
                    await Promise.race([starting, Promise.resolve(undefined)]).catch(
                        () => undefined,
                    ),
                ]),
        );

        // report the first space that does not serve
        for (const [id, space] of settled) {
            const { status, reason } =
                space === undefined
                    ? { status: "starting" as const, reason: "it starts" }
                    : await space.readiness();
            if (status !== "up") {
                return { status, reason: `space ${id}: ${reason}` };
            }
        }

        return this.health.check();
    }

    /** Start a space once while serving, trying again after a failed start. */
    space(space: Identifier<"space">): Promise<Space> {
        return this.pool.activate(space);
    }

    /** Open a space once while serving, answering before it serves. */
    open(space: Identifier<"space">): Promise<Space> {
        return this.pool.open(space);
    }

    /** Locate a space by its identifier or address where its machine answers. */
    async locate(space: Identifier<"space"> | string): Promise<accountObject.PlacementEndpoint> {
        // find the space by its identifier, else by its address in the directory replica
        const parsed = schema.identifier("space").safeParse(space);
        const found = parsed.success
            ? { id: parsed.data }
            : await this.directory.find(accountObject.space, space);
        if (found === undefined) {
            throw AccountError.of("ADDRESS_NOT_FOUND", `address '${space}' not found`);
        }
        const spaceId = schema.identifier("space").parse(found.id);

        // answer this machine's own space at its origin, named by a relay or not, another where it answers
        const placed = await this.directory.placement(spaceId);
        if (placed === undefined) {
            throw AccountError.of(
                "SPACE_UNAVAILABLE",
                "space is unavailable: no machine runs it yet",
            );
        }

        return placed.placement.machine === this.id
            ? { ...placed, url: this.origin }
            : {
                  ...placed,
                  url: await this.directory.answering(placed.placement.machine, this.clock.now()),
              };
    }

    /** Report whether a placed space runs on this machine. */
    isLocal(placed: Pick<accountObject.Placement, "machine" | "space">): boolean {
        return placed.machine === this.id;
    }

    /** Connect to a package of the machine serving a space, calling it as this machine. */
    async connect<Handle extends Package>(
        handle: Handle,
        spaceId: Identifier<"space">,
    ): Promise<ObjectClient<ObjectsOf<Handle>>> {
        return ObjectCollection.http(handle, await this.options(handle, spaceId), this.environment);
    }

    /** Connect to a package's store at the machine serving a space, as this machine. */
    async connection(
        handle: Pick<Package, "id">,
        spaceId: Identifier<"space">,
    ): Promise<ObjectConnection> {
        // reuse the connection to where the space is now, closing one to where it was
        const located = await this.locate(spaceId);
        const isOwn = this.isLocal(located.placement);
        const mounted = `${SpaceMount.url(isOwn ? OWN_MACHINE : located.url, spaceId)}${PackageMount.path(handle.id)}`;
        const url = ObjectConnection.url(mounted);
        const key = `${handle.id} ${spaceId}`;
        const known = this.#connections.get(key);
        if (known?.url === url) {
            return known;
        }
        known?.close("the space moved");

        // connect elsewhere with this machine's token bound to the space, else through itself, vouched for at each call
        const connection = ObjectConnection.open({
            scope: spaceId,
            url,
            ...(isOwn
                ? {
                      network: this.sockets.network(async (request) => {
                          // call the space's package below its mount
                          const { pathname } = new URL(request.url);
                          const below = pathname.slice(new URL(mounted).pathname.length);
                          const called = new Request(`http://space${below}`, request);
                          const space = await this.space(spaceId);

                          return space.call(handle.id, called, async () => this.#self(handle.id));
                      }),
                  }
                : { authorize: this.authorize(handle.id, { partition: spaceId }) }),
            environment: this.environment,
        });
        this.#connections.set(key, connection);

        return connection;
    }

    /** Connect to the universe's account package as this machine, shared across spaces. */
    universeConnection(origin: string): ObjectConnection {
        // reuse the existing connection for this universe origin, opening one once
        const known = this.#universeConnections.get(origin);
        if (known !== undefined) {
            return known;
        }
        const connection = ObjectConnection.open({
            url: ObjectConnection.url(PackageMount.url(origin, accountPackage.id)),
            authorize: this.authorize(accountPackage.id),
            environment: this.environment,
        });
        this.#universeConnections.set(origin, connection);

        return connection;
    }

    /** Connect to the account package of this machine's enrollment as this machine, once. */
    async #accounts(): Promise<ObjectConnection> {
        const enrollment = await this.enrolled("serving spaces");

        return this.universeConnection(enrollment.universe.origin);
    }

    /** Read the client options of a package of the machine serving a space, as this machine. */
    async options(
        handle: Pick<Package, "id">,
        spaceId: Identifier<"space">,
    ): Promise<{ readonly url: string; readonly fetch: (request: Request) => Promise<Response> }> {
        // call a space served elsewhere at its endpoint with this machine's token bound to the space
        const located = await this.locate(spaceId);
        if (!this.isLocal(located.placement)) {
            return {
                url: `${SpaceMount.url(located.url, spaceId)}${PackageMount.path(handle.id)}`,
                fetch: this.fetch(handle.id, { partition: spaceId }),
            };
        }

        // call a space served here as itself, through itself, verified anew at each call
        return {
            url: `${SpaceMount.url(OWN_MACHINE, spaceId)}${PackageMount.path(handle.id)}`,
            fetch: (request) => this.serve(request, async () => this.#self()),
        };
    }

    /** Serve one of a space's packages below the space's path and the package's mount. */
    package(handle: Package, spaceId: Identifier<"space">): Pick<Server, "fetch"> | undefined {
        const { status } = this.health;

        return status === "up" || status === "down"
            ? { fetch: (request) => this.serve(Machine.#mounted(handle, spaceId, request)) }
            : undefined;
    }

    /** Serve a request at the machine's own hosts, in the space of the host. */
    async serve(request: Request, voucher?: Voucher): Promise<Response> {
        // answer probes at the machine's own host
        const probed = this.#isOwnHost(request) ? await this.probe(request) : undefined;
        if (probed !== undefined) {
            return probed;
        }

        // refuse while not serving
        const refused = this.#refusal(request);
        if (refused !== undefined) {
            return refused;
        }

        // serve a space placed here, taking an origin of one placed elsewhere as a name
        const routed = await this.#route(request);
        const isOrigin = SpaceOrigin.of(request, this.domain) !== undefined;
        if (routed === undefined && isOrigin) {
            return this.serveHost(request);
        }

        // relay a request for no space here, such as a tunnel's opening, where the region's relay runs
        const relay = routed === undefined ? await this.relay() : undefined;

        return relay === undefined ? this.#serve(routed, voucher) : relay.fetch(request);
    }

    /** Serve a request at a host the machine takes: an installation origin or a route's host. */
    async serveHost(request: Request): Promise<Response> {
        // refuse before the machine enrolls and while it is paused
        const refused = this.#refusal(request);
        if (refused !== undefined) {
            return refused;
        }

        // redirect shared universe paths arriving at Home's origin
        const universe = await this.universe();
        const restored = Forwarded.restore(request);
        const redirected = universe.redirect(restored);
        if (redirected !== undefined) {
            return redirected;
        }

        // find the space of the name
        const claims = ClaimLookup.of(this.directory.snapshot.read(claimTable));
        const { domains } = universe;
        const routed = await SpaceRequest.host(request, {
            domain: domains.space,
            ...SpaceLookup.of(this.directory, this.id, this.clock),
            route: (host, path, isLocal) => stackObject.Route.locate(claims, host, path, isLocal),
        }).catch((error: unknown) => OriginView.refuse(request, error, this.environment.telemetry));
        if (routed instanceof Response) {
            return routed;
        }

        // relay a name of no space here, where the region's relay runs
        const relay = routed === undefined ? await this.relay() : undefined;

        return relay === undefined ? this.#serve(routed) : relay.fetch(request);
    }

    /** Read the region's relay this machine hosts, started once, absent where it hosts none. */
    relay(): Promise<ProcessRelay | undefined> {
        return this.#relay.get(() => this.#startRelay());
    }

    /** Start the region's relay on a managed machine serving hostnames, at its region's relay. */
    async #startRelay(): Promise<ProcessRelay | undefined> {
        // host none on a machine without hostnames
        const { memory, sockets } = this;
        if (!this.isServingHostnames) {
            return undefined;
        }

        // read the machine's region and its relay's origin
        const snapshot = this.directory.snapshot;
        const row = present(
            await snapshot.read(accountObject.machine.table).findFirst({ where: { id: this.id } }),
            `the machine ${this.id}`,
        );
        const region = await accountObject.Region.require(
            snapshot,
            present(row.region, `the region of the managed machine ${this.id}`).id,
        );

        return new ProcessRelay({
            origin: region.relay,
            region: region.code,
            universe: await this.universe(),
            principal: principal.machine.reference(Scope.universe.id, this.id),
            publisher: (scope) => this.publisher(scope),
            memory,
            sockets,
            send: (request, options) => this.send(request, options),
            refuse: (request, error) =>
                OriginView.refuse(request, error, this.environment.telemetry),
            environment: this.environment,
        });
    }

    /** Report whether a request is for a space served here with the package below its mount. */
    async isSpaceRequest(request: Request): Promise<boolean> {
        // find a space the request names, none before the machine serves
        const routed = this.health.status === "up" ? await this.#route(request) : undefined;
        const mounted =
            routed === undefined || routed.moved !== undefined
                ? undefined
                : PackageMount.parse(new URL(routed.request.url).pathname);
        if (routed === undefined || mounted === undefined) {
            return false;
        }

        // activate the space on demand and require it to serve the mounted package
        const { instance } = await this.space(routed.space);

        return instance.packages.some((handle) => handle.id === mounted.packageId);
    }

    /** Read a machine's health from its enrollment and the status the universe declares. */
    static health(
        enrollment: MachineEnrollment | undefined,
        status: accountObject.MachineStatus | undefined,
    ): HealthState {
        // wait for both, serve while enabled, and refuse with the status otherwise
        if (enrollment === undefined) {
            return { status: "down", reason: "it is not enrolled" };
        } else if (status === undefined) {
            return {
                status: "starting",
                reason: "its status has not replicated from the universe yet",
            };
        } else if (status === "enabled") {
            return { status: "up", reason: "its account enables it" };
        } else {
            return { status: "down", reason: `its account set its status to ${status}` };
        }
    }

    /** Update the machine's health from its directory copy: up while enrolled and enabled. */
    async updateHealth(): Promise<void> {
        // read the enrollment and the status the universe declares
        const enrollment = await this.#enrollment();
        const { status } = await this.#replicated();
        const state = Machine.health(enrollment, status);
        this.health.set(state.status, state.reason);
    }

    /** Serve the spaces while the account enables the machine, until it is revoked or stops. */
    async follow(following: Following): Promise<void> {
        // wait for the machine's record to state an enrollment
        const { signal, synced } = following;
        this.health.set("starting", "it reads its enrollment");
        while ((await this.#enrollment()) === undefined) {
            this.health.set("down", "it is not enrolled");
            synced();
            await abortable(following.changed(), signal);
        }

        // require the machine's key before anything signs
        this.health.set("starting", "it loads its key");
        await this.identity.key();

        // let the follows of its universe start, then serve its own partition while enrolled
        this.#enrolling.resolve();
        this.health.set("starting", "it opens its own partition");
        const partition = await this.#partition?.();

        // announce what this machine runs whether it serves or pauses, sweep idle spaces, and purge expired copies
        let tunnel: AsyncDisposable | undefined;
        const announced = this.#announceServing(signal);
        const sweeping = this.#sweepIdle(signal);
        const purging = this.#purgeDeletedLoop(signal);
        const sandboxed = this.#checkSandbox(signal);
        try {
            // follow the replicas of this machine's status and the placements here until stopped
            const tables = [accountObject.machine.table, placement.table];
            let replicated = "";
            let current:
                | {
                      readonly status:
                          | SelectRecord<typeof accountObject.machine.table>["status"]
                          | undefined;
                      readonly placements: readonly SelectRecord<typeof placement.table>[];
                  }
                | undefined;
            const isChanged = async () => {
                // read the status and placements once and check whether they moved
                const next = await this.#replicated();
                const serialized = canonicalize(next);
                if (serialized === replicated) {
                    return false;
                }
                current = next;
                replicated = serialized;

                return true;
            };
            while (!signal.aborted) {
                // wait for a change
                await this.database.log.waitUntil(isChanged, signal, { tables });
                const latest = present(current, "the machine's replicated state");

                // open a personal machine's tunnel while enrolled
                const isEnrolled = await this.isEnrolled();
                if (latest.status !== undefined && isEnrolled) {
                    tunnel ??= await this.#openTunnel();
                }

                // serve the spaces, then report caught up
                await this.#reconcile(latest);
                synced();
            }
            signal.throwIfAborted();
        }
        // stop the spaces however serving ended, then the machine's partition
        finally {
            try {
                await this.#stopServing(tunnel, announced, sweeping, purging);
                await sandboxed;
            } finally {
                await partition?.[Symbol.asyncDispose]();
            }
        }
    }

    /** Probe the server sandbox once at startup so `/readyz` stays down on failure. */
    async #checkSandbox(signal: AbortSignal): Promise<void> {
        // skip the probe when not required or already stopping
        if (this.#sandboxState.status === "up" || signal.aborted) {
            return;
        }

        // bound the probe by both shutdown and timeout so a hanging probe never blocks stop
        const probeController = new AbortController();
        let isTimedOut = false;
        const onShutdown = () => probeController.abort(signal.reason);
        signal.addEventListener("abort", onShutdown, { once: true });
        const timeout = this.clock
            .sleep(SANDBOX_CHECK_TIMEOUT_MILLISECONDS, probeController.signal)
            .then(
                () => {
                    isTimedOut = true;
                    probeController.abort(
                        MachineError.of("SERVER_BROKEN", "sandbox probe timed out"),
                    );
                },
                () => {},
            );
        try {
            const probe = this.runtime.checkSandbox?.(probeController.signal) ?? Promise.resolve();
            await abortable(probe, probeController.signal);
            this.#sandboxState = { status: "up", reason: "its sandbox starts" };
        } catch (error) {
            if (signal.aborted && !isTimedOut) {
                return;
            }
            const failure = isTimedOut
                ? MachineError.of("SERVER_BROKEN", "sandbox probe timed out")
                : error;
            this.#capture(failure);
            const detail = failure instanceof Error ? failure.message : String(failure);
            this.#sandboxState = { status: "down", reason: detail };
        } finally {
            signal.removeEventListener("abort", onShutdown);
            probeController.abort();
            await timeout;
        }
    }

    /** Find the space placed here a request names at the machine's own hosts. */
    async #route(request: Request): Promise<SpaceRequest | undefined> {
        return SpaceRequest.of(request, {
            domain: this.domain,
            find: SpaceLookup.of(this.directory, this.id, this.clock).find,
        });
    }

    /** Refuse a request by the machine's health, letting its instances call it while it drains. */
    #refusal(request: Request): Response | undefined {
        // serve while serving, and an instance's own call while draining, as a sidecar outlives its pod's containers
        const refused = this.health.refusal();
        const isInstanceCall = this.health.status === "draining" && this.#isInstance(request);
        if (refused === undefined || isInstanceCall) {
            return undefined;
        }

        return OriginView.refuse(request, refused, this.environment.telemetry);
    }

    /** Report whether a request carries the secret of an instance this machine runs. */
    #isInstance(request: Request): boolean {
        const secret = Bearer.token(request.headers.get("authorization"));

        return secret !== undefined && this.runtime.identify(secret) !== undefined;
    }

    /** Serve a request in the space the machine found for it. */
    async #serve(routed: SpaceRequest | undefined, voucher?: Voucher): Promise<Response> {
        // answer 404 to a request naming no space, and move one at a former name or placed elsewhere
        if (routed === undefined) {
            return new Response(null, { status: 404 });
        } else if (routed.moved !== undefined) {
            return SpaceRequest.move(routed.moved);
        }

        // open the space and hand it the request, refusing a space that does not open
        const { request } = routed;
        try {
            const opening = this.open(routed.space);
            const space = await (ViewState.navigation(request) === undefined
                ? opening
                : this.#awaitStart(routed.space, opening));

            return await space.fetch(request, voucher);
        } catch (error) {
            return OriginView.refuse(request, error, this.environment.telemetry);
        }
    }

    /** Wait a moment for a space a page loads from, then refuse it as starting. */
    async #awaitStart(id: Identifier<"space">, starting: Promise<Space>): Promise<Space> {
        const deadline = Deadline.after(STARTING_RETRY_MILLISECONDS, this.clock);

        return await deadline
            .race(starting, `space '${id}' starts longer than a page load waits`)
            .catch((error: unknown) => {
                // refuse a space still starting, and pass on why another did not start
                if (!Deadline.isPassed(deadline.signal)) {
                    throw error;
                }
                throw MachineError.of(
                    "SPACE_UNAVAILABLE",
                    `space '${id}' is unavailable: starting`,
                    { retryAfter: STARTING_RETRY_MILLISECONDS },
                );
            });
    }

    /** Address a call below a space's path and a package's mount, as it arrives. */
    static #mounted(handle: Package, spaceId: Identifier<"space">, request: Request): Request {
        // put the call's path below the space's and the package's
        const url = new URL(request.url);
        const mount = `${SpaceMount.path(spaceId)}${PackageMount.path(handle.id)}`;
        url.pathname = `${mount}${url.pathname}`;

        return copyRequest(request, {}, url.href);
    }

    /** Authenticate this machine calling its own spaces, for one call's latency. */
    #self(audience: PackageId = installationPackage.id): Authentication {
        const now = this.clock.now();

        return {
            caller: Caller.of(principal.machine.reference(Scope.universe.id, this.id)),
            credential: {
                kind: "machine",
                id: this.id,
                audience,
                verifiedAt: now,
                expiresAt: now + MACHINE_CALL_MILLISECONDS,
            },
        };
    }

    /** Serve, pause or close the spaces as the replicas declare. */
    async #reconcile(current: {
        readonly status: SelectRecord<typeof accountObject.machine.table>["status"] | undefined;
        readonly placements: readonly SelectRecord<typeof placement.table>[];
    }): Promise<void> {
        // leave a drained machine closed until it resumes
        if (this.health.status === "draining") {
            return;
        }

        // close the spaces while not enrolled
        if (!(await this.isEnrolled())) {
            this.health.set("down", "it is not enrolled");
            await this.#closeSpaces();
        }
        // serve while the account enables the machine
        else if (current.status === "enabled") {
            await this.#sync(current.placements);
        }
        // pause while it drains or disables the machine
        else if (current.status !== undefined) {
            await this.#pause(current.status);
        }
        // wait for the status
        else {
            this.health.set("starting", "its status has not replicated from the universe yet");
        }
    }

    /** Sync the machine's spaces to the directory. */
    async #sync(rows: readonly SelectRecord<typeof placement.table>[]): Promise<void> {
        // transition to up on first sync, start alarms, then reconcile hosted partitions
        this.#lastUniverseContactAt = this.clock.now();
        const isFirstUp = this.health.status !== "up";
        if (isFirstUp) {
            this.health.set("up", "its account enables it");
            this.alarm.start();
        }
        await this.pool.sync(rows, isFirstUp);
        this.#isSynced = true;
    }

    /** Pause serving: refuse requests and close every space. */
    async #pause(
        status: SelectRecord<typeof accountObject.machine.table>["status"],
    ): Promise<void> {
        // refuse requests until the next serve
        this.health.set("down", `its account set its status to ${status}`);

        // close every space
        await this.#closeSpaces();
    }

    /** Stop serving: drain the machine, then close the tunnel. */
    async #stopServing(
        tunnel: AsyncDisposable | undefined,
        announced: Promise<void>,
        sweeping: Promise<void>,
        purging: Promise<void>,
    ): Promise<void> {
        // drain the machine, then close the tunnel its spaces answered through
        try {
            await this.drain();
        } finally {
            await tunnel?.[Symbol.asyncDispose]();
            await announced;
            await sweeping;
            await purging;
            this.health.set("stopped", "it stopped serving");
        }
    }

    /** Close the connections to the spaces' machines and the account package, opened anew later. */
    #closeConnections(): void {
        // close each, forgetting them for the next serving to open anew
        for (const connection of this.#connections.values()) {
            connection.close("the machine stopped serving");
        }
        this.#connections.clear();
        for (const connection of this.#universeConnections.values()) {
            connection.close("the machine stopped serving");
        }
        this.#universeConnections.clear();
    }

    /** Stop the alarm scheduler and close every active space. */
    async #closeSpaces(): Promise<void> {
        await this.alarm.stop();
        await this.pool.closeAll();
    }

    /** Periodically evict idle on-demand spaces until serving stops. */
    async #sweepIdle(signal: AbortSignal): Promise<void> {
        // skip sweeping under eager policy or when no idle window is configured
        const { policy } = this.pool;
        if (policy.kind !== "on-demand" || policy.idleMilliseconds === undefined) {
            return;
        }
        const interval = Math.max(1_000, Math.floor(policy.idleMilliseconds / 2));
        while (!signal.aborted) {
            // wait one sweep interval, then evict idle spaces while up
            try {
                await this.clock.sleep(interval, signal);
            } catch {
                return;
            }
            if (signal.aborted || this.health.status !== "up") {
                continue;
            }
            await this.pool.sweepIdle().catch((error: unknown) => this.#capture(error));
        }
    }

    /** Purge expired spaces from the regional bucket on startup, then daily. */
    async #purgeDeletedLoop(signal: AbortSignal): Promise<void> {
        // skip when no regional bucket is attached
        const { bucket } = this;
        if (bucket === undefined) {
            return;
        }
        const day = 24 * 3_600_000;
        while (!signal.aborted) {
            try {
                await this.health.waitUp(signal);
                await this.synced(signal);
            } catch {
                return;
            }
            if (signal.aborted) {
                return;
            }
            await this.#purgeDeleted(bucket).catch((error: unknown) => this.#capture(error));
            try {
                await this.clock.sleep(day, signal);
            } catch {
                return;
            }
        }
    }

    /** Scan regional copy indexes and purge expired deleted or moved spaces. */
    async #purgeDeleted(bucket: Bucket): Promise<void> {
        // require a managed machine's region in the directory replica before checking placements
        const ownRow = await this.directory.snapshot
            .read(accountObject.machine.table)
            .findFirst({ where: { id: this.id } });
        if (ownRow?.kind === "managed" && ownRow.region?.id === undefined) {
            throw MachineError.of(
                "ARCHIVE_BROKEN",
                `cannot purge regional bucket: region of machine '${this.id}' is missing in directory`,
            );
        }
        const ownRegion = ownRow?.region?.id;

        // purge deleted and moved space copies past retention
        await SpaceArchiveStore.purge(bucket, this.environment, (spaceId) =>
            this.#isPlacedInRegion(spaceId, ownRegion),
        );
    }

    /** Report whether a space is placed on or moving to this machine or its region. */
    async #isPlacedInRegion(
        spaceId: Identifier<"space">,
        regionId: string | undefined,
    ): Promise<boolean> {
        // read the space's placement and check both its current machine and any move target
        const placed = await this.directory.snapshot
            .read(accountObject.placement.table)
            .findFirst({ where: { space: { id: spaceId } } });
        if (placed === undefined) {
            return false;
        }
        const machineIds = [
            placed.machine.id,
            ...(placed.target === null ? [] : [placed.target.id]),
        ];
        if (regionId === undefined) {
            return machineIds.includes(this.id);
        }
        for (const machineId of machineIds) {
            const row = await this.directory.snapshot
                .read(accountObject.machine.table)
                .findFirst({ where: { id: machineId } });
            if (row?.region?.id === regionId) {
                return true;
            }
        }

        return false;
    }

    /** Announce what this machine runs once it serves, reporting a failed announcement. */
    async #announceServing(signal: AbortSignal): Promise<void> {
        await this.announce(signal).catch((error: unknown) => {
            // capture failures
            if (error !== signal.reason) {
                this.#capture(error);
            }
        });
    }

    /** Read the replicas of this machine's status, absent before it arrives, and its placements. */
    async #replicated() {
        // read the status
        const [row] = await this.database
            .select({ status: accountObject.machine.table.status })
            .from(accountObject.machine.table)
            .where(eq(accountObject.machine.table.id, this.id));

        // read the placements of the spaces the machine serves or receives
        const placements = await this.database
            .snapshot()
            .read(placement.table)
            .findMany({
                where: { OR: [{ machine: { id: this.id } }, { target: { id: this.id } }] },
                orderBy: { space: "asc" },
            });

        return { status: row?.status, placements };
    }

    /** The origin the machine answers at: its endpoint, else its name at the relay once renewed. */
    get origin(): string {
        return this.#origin;
    }

    /** Open a personal machine's tunnel to its relay, dialing until closed. */
    async #openTunnel(): Promise<AsyncDisposable> {
        // open none for a managed machine, which answers at its declared origin, nor for a personal one without a relay
        const enrollment = await this.enrolled("opening its tunnel");
        const relayed = this.#tunnel;
        if (enrollment.kind === "managed" || relayed === undefined) {
            return { [Symbol.asyncDispose]: async () => {} };
        }

        // dial the configured relay, else the account region's
        const universe = UniverseOrigin.of(enrollment.universe);
        const { issuer } = universe;
        const accounts = this.#session(enrollment).client(accountPackage);
        const configured = relayed.url;
        const regional = async () =>
            `${(await accounts.machine.tunnel({ accountId: enrollment.accountId, id: this.id })).url}${TUNNEL_PATH}`;
        const binding = { lifetime: TUNNEL_TOKEN_LIFETIME_MILLISECONDS };
        const tunnel = TunnelClient.open({
            url: configured === undefined ? regional : async () => configured,
            machineId: this.id,
            fetch: relayed.fetch,
            // open a forwarded upgrade's socket at this machine's host, as its listener would
            websocket: (upgrade) =>
                this.sockets.open(
                    (request) => relayed.fetch(request),
                    present(WebSocketUpgrade.of(upgrade), "the forwarded WebSocket upgrade"),
                ),
            environment: this.environment,
            token: (audience) =>
                this.identity.at(issuer, (request) => this.send(request)).token(audience, binding),
            renewed: ({ name, lapsesAt }, url) => {
                // answer at the relayed name, and publish the tunnel until it lapses
                this.#origin = universe.url(name);
                this.#publish(enrollment, new URL(url).origin, lapsesAt).catch((error: unknown) =>
                    this.scope.captureException(error),
                );
            },
            changed: relayed.changed,
        });

        return { [Symbol.asyncDispose]: () => tunnel.close() };
    }

    /** Publish the machine's tunnel at its relay until it lapses. */
    async #publish(enrollment: MachineEnrollment, relay: string, lapsesAt: number): Promise<void> {
        await this.#session(enrollment).client(accountPackage).machine.relay({
            accountId: enrollment.accountId,
            id: this.id,
            url: relay,
            lapsesAt,
        });
    }

    /** Open this machine's session at the universe of an enrollment. */
    #session(enrollment: MachineEnrollment): Session {
        const send: Fetch = (request) => this.send(request);

        return new Session(this.identity.at(Machine.#issuer(enrollment), send), {
            universe: enrollment.universe.origin,
            send,
            bookmark: new Bookmark(),
            environment: this.environment,
        });
    }

    /** Read the issuer of this machine's tokens: its universe's. */
    static #issuer(enrollment: MachineEnrollment): string {
        return UniverseOrigin.of(enrollment.universe).issuer;
    }

    /** Read this machine's valid enrollment, absent before it enrolls and after a revoke. */
    async #enrollment(view?: Pick<Snapshot, "read">): Promise<MachineEnrollment | undefined> {
        const enrollment = await this.#readEnrollment(view);

        return enrollment?.status === "enrolled" ? enrollment : undefined;
    }
}
