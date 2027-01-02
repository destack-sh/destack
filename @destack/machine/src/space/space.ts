import {
    installation,
    Binding,
    bucket,
    build,
    Build,
    Database,
    dependency,
    instance,
    installationRevision,
    InstallationRevision,
    Installation,
    type PackageRequirement,
    ObjectBindingKind,
    type InstallationOutcome,
    type InstallationRefusal,
    SPACE_PROVIDER,
    type SpaceProvider,
    StoreProvider,
} from "@destack/installation/object";
import { TelemetryScope } from "@destack/telemetry";
import * as registryObject from "@destack/registry/object";
import { findOwnerHome } from "../machine/registry.ts";
import * as packageRuntime from "@destack/package/runtime";
import { and, eq, gt, isNotNull, min, sql, Table, TABLE, type TableState } from "@destack/db";
import { Failure } from "@destack/error";
import { connectBunSqlite } from "@destack/db/sqlite/host";
import { SpaceStore } from "./store.ts";
import { ARCHIVE_GRACE_MILLISECONDS, SpaceArchive, SpaceSource } from "./archive/index.ts";
import { SpaceNetwork } from "./network.ts";
import {
    type UniverseDirectory,
    type ExternalStorage,
    type Voucher,
    Health,
    type PackageImplementation,
    ObjectSink,
    ObjectStore,
    type PackageHandler,
    type PackageServer,
    type PackageSource,
    RemoteStore,
} from "@destack/object/server";
import {
    ObjectType,
    CallKey,
    type CursorPage,
    Egress,
    ObjectHandlerClient,
    InstallationBinding,
    InstallationMount,
    OBJECT_KIND,
    AccessPresentation,
    type Package,
    PackageDescription,
    PackageMount,
    type ProcedureRouter,
    Provisioned,
    ResourceState,
    Signer,
    SpaceMount,
} from "@destack/object";
import {
    type AccessContext,
    accessGrant,
    accessRelationship,
    type Authentication,
    Caller,
    CONTAINED,
    Grant,
    InstallationId,
    principal,
} from "@destack/access";
import { Exchange, type ExchangeSubject } from "@destack/access/token";
import { type Identity, IdentityKeystore, type IdentityRegistry } from "@destack/account/identity";
import {
    LOOPBACK_DOMAIN,
    S3Origin,
    SpaceAddress,
    type UniverseOrigin,
} from "@destack/account/address";
import accountPackage from "@destack/account/package";
import {
    BlobStore,
    type Controller,
    type ControllerSet,
    type Cursor,
    type DatabaseConnection,
    DatabaseHandle,
    databaseProvider,
    type Reconciliation,
    type Snapshot,
} from "@destack/db/database";
import { BOOTSTRAP_PACKAGES, MAIN_DATABASE } from "@destack/installation/declare";
import { DeclarationReference } from "@destack/package/declare";
import { Setting } from "@destack/setting";
import { SettingValue } from "@destack/setting/object";
import installationPackage from "@destack/installation/package";
import { Backoff, Deadline, RetryPolicy, Telemetry, waitAborted } from "@destack/environment";
import type { Deriver } from "@destack/identity";
import {
    defineWorkload,
    type Sockets,
    InstallationRoot,
    PackageContext,
    type ExportReference,
    type RunImport,
    type ServerContext,
    type WorkloadImplementation,
    type WorkloadContext,
    WorkloadInstance,
} from "@destack/object/workload";
import { BuildImage, BuildManifest, BuildReader, type ImportMap } from "@destack/package/manifest";
import {
    type Connector,
    EGRESS_PROVIDER,
    type ExternalClient,
    type Lease,
    ResourceDeclaration,
    ResourceHandle,
    ResourceId,
    ResourceRecord,
} from "@destack/resource";
import { BucketKind } from "@destack/bucket";
import { BucketBlobStorage } from "@destack/bucket/blob";
import { CatalogueBucketHost } from "@destack/bucket/catalogue";
import { ResourceContext } from "@destack/resource/context";
import {
    Bookmark,
    type ObjectClient,
    type ObjectsOf,
    ObjectCollection,
    createClient,
    ObjectRemote,
    ObjectConnection,
} from "@destack/object/client";
import { type Credential, Session } from "@destack/account/client";
import { graph, PackageId, PackageRelease, type PackageVersion } from "@destack/package";
import {
    canonicalize,
    Digest,
    type Identifier,
    type JsonValue,
    nth,
    present,
    schema,
    Version,
} from "@destack/schema";
import {
    REQUEST_LIFETIME_MILLISECONDS,
    Scope,
    Subject,
    replicaPosition,
    type Subscription,
} from "@destack/sync";
import type * as sync from "@destack/sync";
import { InstallationError } from "@destack/installation/error";
import { GitAuthor } from "@destack/git";
import type {
    EgressCaller,
    InstanceSpec,
    WorkloadInstallation,
    WorkloadResource,
} from "../runtime/runtime.ts";
import { InstallationTarget } from "../installation/target.ts";
import registryPackage from "@destack/registry/package";
import { S3Credentials, type S3Server } from "@destack/bucket/s3";
import { SpaceRemote } from "./remote.ts";
import { BuildBundle } from "@destack/build/bundle";
import { type BuildPull, BuildOrigin, BuildStore } from "@destack/build/store";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { LocalBlobStorage } from "@destack/bucket/file";
import { bucketProvider } from "@destack/bucket/provider";
import { DatabasePersonalKeyring, EventStore } from "@destack/event/store";
import { GraphIndex } from "./graph.ts";
import { ArchiveDatabaseHost, ReleaseTypes, SpaceDatabase, SpaceDatabaseHost } from "./database.ts";
import { Traffic } from "../gateway/traffic.ts";
import { PackageError } from "@destack/package/error";
import { serveS3 } from "../resource/s3.ts";
import { ProviderIndex } from "../resource/resource.ts";
import { SpaceRestore } from "./restore.ts";
import { backupCursor } from "./schedule.ts";
import { SpaceTransfer } from "../transfer/transfer.ts";
import { stopInstances } from "../installation/deployment.ts";
import { InstallationController } from "../installation/controller.ts";
import type { Binder } from "../resource/binding.ts";
import type { SpaceRole } from "./placement.ts";
import type { OtlpSignal } from "@destack/telemetry/otlp";
import { Gateway } from "../gateway/index.ts";
import { DRAIN_TIMEOUT_MILLISECONDS, type Machine } from "../machine/index.ts";
import { foldUsage, Measurement, MeterReader } from "../meter/index.ts";
import { MachineError } from "../error/index.ts";
import {
    GRANT_DETAIL,
    type ConsentRequest,
    type PermissionPrompt,
} from "@destack/account/authentication";
import * as accountObject from "@destack/account/object";
import { Account, AccountReference, HOME_INSTALLATION } from "@destack/account/object";
import * as stackObject from "@destack/installation/object";

/** The origin in-process installations call their space's stack service at, in process. */
const STACK_ORIGIN = "http://stack.localhost";

/** The milliseconds a caller waits before asking again for a space not instantiated yet. */
export const SPACE_RETRY_MILLISECONDS = 1000;

/** The origin below which in-process installations address other installations. */
const EGRESS_ORIGIN = `http://egress.localhost${Egress.path}`;

/** The mount of OTLP/HTTP, which the installations taking a space's telemetry serve. */
const OTLP_MOUNT = "otlp";

/** A mount an installation of the space declares, at its path below its package's path. */
export interface Mount {
    /** The installation answering it. */
    readonly installationId: Identifier<"installation">;
    /** The installation's package. */
    readonly packageId: PackageId;
    /** The mount's name in its package. */
    readonly name: string;
    /** The mount's path below the package's path. */
    readonly path: string;
}

/** An installation with its build: the revision in effect and the image the machine runs. */
export interface InstallationBuild {
    /** The installation. */
    readonly installation: Installation;
    /** The revision in effect. */
    readonly revisionId: Identifier<"installation-revision">;
    /** The image the machine runs. */
    readonly image: Digest;
    /** The declarations of the build the machine runs, without its object types. */
    readonly declarations: graph.Declaration[];
    /** The build served before, which serves while this one is refused. */
    readonly previous: InstallationBuild | undefined;
}

/** One run of an installation within a start: its id, load, server or isolate and connections. */
interface InstallationRun {
    /** The installation's identifier. */
    readonly installationId: Identifier<"installation">;
    /** The connections the run opened, closed once the start keeps it no longer. */
    readonly connections: DisposableStack;
    /** Its build's load: a trusted server or none, an isolate, or why it failed. */
    readonly load:
        | { readonly kind: "host"; readonly server: PackageServer | undefined }
        | { readonly kind: "client" }
        | { readonly kind: "failed"; readonly error: unknown };
    /** The server or isolate running it, or why it failed to load or start. */
    readonly outcome:
        | {
              readonly kind: "server";
              readonly server: PackageSource;
              /** Starts what renders its views in the store's process. */
              readonly views: () => Promise<WorkloadImplementation["view"]>;
          }
        | {
              readonly kind: "client";
              readonly client: ObjectHandlerClient;
              /** Starts what renders a trusted package's views in the store's process. */
              readonly views: (() => Promise<WorkloadImplementation["view"]>) | undefined;
          }
        | {
              readonly kind: "failed";
              readonly reason: Extract<InstallationRefusal["reason"], "LoadFailed" | "StartFailed">;
              readonly error: unknown;
          };
}

/** A resource of a space with content beside the space's database. */
export interface SpaceResource {
    /** The resource. */
    readonly reference: sync.ObjectReference;
    /** Its name in the space. */
    readonly name: string;
    /** The resource as its provider reads it. */
    readonly record: ResourceRecord;
    /** Its applied states. */
    readonly states: readonly unknown[];
    /** How its provider copies its content. */
    readonly snapshotter: NonNullable<SpaceProvider["snapshot"]>;
}

/** One start of a space's workload: its role, the store and gateway it serves, and its buckets. */
export interface SpaceStart {
    /** The space's role on the machine this start serves. */
    readonly role: SpaceRole;
    /** The workload's context of this start. */
    readonly context: WorkloadContext;
    /** The partitions the start serves: the space, and its account when it is the home. */
    readonly partitions: readonly string[];
    /** The host of the space's buckets. */
    readonly buckets: CatalogueBucketHost;
    /** The S3 API over the space's buckets. */
    readonly s3: Pick<S3Server, "fetch" | "serve">;
    /** The account package's remote of this start, signed as the space or its installations. */
    readonly remote: ObjectRemote;
    /** The claim type of unique index names, and the universe that serves it. */
    readonly directory: UniverseDirectory;
    /** The graphs of the space's builds, served as external objects. */
    readonly external: ExternalStorage;
    /** The start's own controllers: the space's reconcile and a rated primary's meter. */
    readonly controllers: readonly ((store: ObjectStore, binder: Binder) => Controller)[];
    /** The start's own cursors, such as a rated primary's readings. */
    readonly cursors: readonly ((store: ObjectStore) => Cursor)[];
    /** The installations a primary serves, from the machine's builds. */
    installed: readonly InstallationBuild[];
    /** The store's refusals of the last installed set, absent once a build failed to start. */
    refused:
        | {
              readonly keys: ReadonlySet<string>;
              readonly refusals: ReadonlyMap<
                  Identifier<"installation">,
                  InstallationRefusal | null
              >;
          }
        | undefined;
    /** The primary's installation rows, with or without a build. */
    readonly rows: readonly Installation[];
    /** The installations that failed to open, with why. */
    readonly failed: ReadonlyMap<Identifier<"installation">, unknown>;
    /** The builds of the distribution's releases of the bootstrap packages, by package. */
    readonly bootstrap: ReadonlyMap<PackageId, BuildReader>;
    /** The space's store, once it serves. */
    readonly store: PromiseWithResolvers<ObjectStore>;
    /** The connections the start opened, closed as it retires. */
    readonly connections: DisposableStack;
    /** The start's remotes of scopes at other homes, by scope. */
    readonly remotes: Map<string, SpaceRemote>;
}

/** An installed server as a start reads it once: its types, its providers and its server. */
interface ServerRead {
    /** The package's types, the handled ones in place, and the providers it serves. */
    readonly package: {
        readonly objects: readonly ObjectType[];
        readonly providers: PackageImplementation["providers"];
    };
    /** The resolved server. */
    readonly server: PackageSource;
    /** Whether the server provides, binds or provisions what the space's own servers read. */
    readonly isProviding: boolean;
}

/** The memory an instance's run time counts in GB-seconds at: 128 MB. */
const INSTANCE_GIGABYTES = 0.125;

/** The region a machine's S3 requests are signed for. */
const S3_REGION = "local";

/** Why an active space cannot be idle-evicted. */
type SpaceIdleBlocker =
    | "in-flight"
    | "reconciling"
    | "archive-dirty"
    | "running-job"
    | "role"
    | "alarm-due"
    | "failed-instance"
    | "behind-follower";

/** A space a machine hosts: its database, blobs, events, placement and workload. */
export class Space {
    /** The space. */
    readonly id: Identifier<"space">;
    /** The machine hosting the space. */
    readonly machine: Machine;
    /** The space's database: its SQLite file, or its schema in a cluster. */
    readonly database: DatabaseConnection & { readonly close: () => Promise<void> };
    /** The space's blobs, in a directory of its own. */
    readonly blobs: BlobStore;
    /** The space's events, their segments in its blobs. */
    readonly events: EventStore;
    /** The providers of the space's resources: databases, Git and mail. */
    readonly providers: readonly (SpaceProvider | StoreProvider)[];
    /** The connectors of the space's Git storages and its mail. */
    readonly connectors: readonly Connector[];
    /** The keystore of the space's keys under the machine's keyring. */
    readonly keystore: IdentityKeystore;
    /** The universe the space's machine enrolled at. */
    readonly universe: UniverseOrigin;
    /** The space's own builds, over the machine's bundled layer and builds. */
    readonly builds: BuildStore;
    /** What the space opened, closed once the space stops. */
    readonly #lifetime: AsyncDisposableStack;
    /** The space's buckets, once served. */
    #buckets: CatalogueBucketHost | undefined;
    /** The graph views of the space's builds, once read. */
    #graphs: GraphIndex | undefined;
    /** The images pulled into the machine's builds or pulling, by image. */
    readonly #pulled = new Map<Digest, Promise<BuildImage>>();
    /** The packages whose runs share no isolate with other spaces, as a shared one ended. */
    readonly #unshared = new Set<PackageId>();
    /** Number of active in-flight requests/calls on this space. */
    #inFlight = 0;
    /** Number of active reconciliation passes blocking idle eviction. */
    #reconciling = 0;
    /** Last idle blocker reason logged. */
    #lastBlocker: SpaceIdleBlocker | undefined;
    /** Clock timestamp when this space opened. */
    readonly #openedAt: number;
    /** Regional archiver owned by this space when the machine has a regional bucket. */
    readonly archive: SpaceArchive | undefined;
    /** Whether the space serves every installation at its revision, and why not. */
    readonly health: Health;
    /** The identities of the space and its installations, reusing their tokens, by subject. */
    readonly #identities = new Map<string, Identity>();
    /** The failure each installation serving nothing reported last, by installation. */
    readonly #failed = new Map<Identifier<"installation">, string>();
    /** The current start's installation runs, by installation, revision, image and capabilities. */
    #runs:
        | {
              readonly start: SpaceStart;
              readonly runs: ReadonlyMap<string, InstallationRun>;
          }
        | undefined;
    /** The last reconciled installation state key for the current start. */
    #servedState: { readonly start: SpaceStart; readonly key: string } | undefined;
    /** The start of the space's workload, once asked. */
    #starting: Promise<void> | undefined;
    /** The first start the workload prepares, which calls wait for. */
    readonly #prepared = Promise.withResolvers<SpaceStart>();
    /** Why the space cannot start, absent while it may. */
    refusal: Error | undefined;
    /** The gateway routing the space's requests and its installations' calls. */
    readonly #gateway: Gateway;
    /** The space's running workload, once started. */
    #instance: WorkloadInstance | undefined;
    /** The space store's side of its machine's sockets. */
    readonly #sockets: Sockets;
    /** The workload's current start. */
    #start: SpaceStart | undefined;
    /** Why the start keeps the tables of installations whose new release cannot change them. */
    #refused: ReadonlyMap<Identifier<"installation">, unknown> = new Map();
    /** The person whose restore is under way, null for none. */
    #restorer: Subject | null = null;
    /** Ends once no restore is under way. */
    #opening = Promise.withResolvers<void>();
    /** Each installed server the current start read, by the server. */
    #reads = new Map<PackageSource, ServerRead>();
    /** The current start's own servers, with the installed servers they read. */
    #own:
        | {
              readonly over: readonly PackageSource[];
              readonly servers: readonly PackageSource[];
              readonly control: (
                  store: ObjectStore,
                  cursors: SpaceStart["cursors"],
              ) => readonly ControllerSet[];
          }
        | undefined;

    /** Host a space over its opened database, blobs and events on a machine. */
    constructor(
        fields: Pick<
            Space,
            | "id"
            | "machine"
            | "database"
            | "blobs"
            | "events"
            | "providers"
            | "connectors"
            | "universe"
        > & {
            /** What the space opened, closed once the space stops. */
            readonly lifetime: AsyncDisposableStack;
            /** The universe's registry of identities, which the space's keystore publishes to. */
            readonly identities: IdentityRegistry;
            /** Regional archiver created before the database opened, absent without a bucket. */
            readonly archive?: SpaceArchive;
        },
    ) {
        // set the space, its machine and stores, and its keys under the machine's keyring
        this.id = fields.id;
        this.machine = fields.machine;
        this.#openedAt = fields.machine.clock.now();
        this.database = fields.database;
        this.blobs = fields.blobs;
        this.events = fields.events;
        const spaceArchive = fields.archive;
        this.archive = spaceArchive;
        this.providers =
            spaceArchive === undefined
                ? fields.providers
                : fields.providers.map((provider) =>
                      provider.code === fields.machine.databases.provider
                          ? databaseProvider(
                                fields.lifetime.use(
                                    new ArchiveDatabaseHost(fields.machine.databases, spaceArchive),
                                ),
                                stackObject.database,
                            )
                          : provider,
                  );
        this.connectors = fields.connectors;
        this.universe = fields.universe;
        this.#lifetime = fields.lifetime;
        this.builds = new BuildStore({
            blobs: fields.blobs,
            environment: fields.machine.environment,
            layer: fields.machine.builds.layer,
            sources: [fields.machine.builds],
            pull: (packageId, digest) =>
                fields.machine.cache.pull(packageId, { kind: "manifest", digest }, "all"),
        });
        this.keystore = new IdentityKeystore(
            fields.machine.keyring,
            fields.identities,
            fields.machine.environment,
        );
        this.health = new Health(fields.id, fields.machine.environment.telemetry);
        this.#sockets = fields.machine.sockets.instance(fields.id);
        this.#gateway = new Gateway(this);
        this.#prepared.promise.catch(() => undefined);
    }

    /** Open a space on its machine: its database, blobs, events, keys and gateway. */
    static open(machine: Machine, id: Identifier<"space">): Promise<Space> {
        // open the space in a span of its own, linked to the triggering pass
        const { environment, keyring, databases, schema: spaceSchema } = machine;

        return Telemetry.detach(environment.telemetry, (links) =>
            machine.scope.span(
                "destack.space.open",
                { "destack.space.id": id },
                async () => {
                    // decide where the space's data comes from before creating or modifying any file
                    const lifetime = new AsyncDisposableStack();
                    try {
                        const reference = databases.reference(id, id);
                        const localPath = localDatabasePath(databases, reference);
                        const hasLocal = await databases.exists(reference);
                        const hasLocalFile =
                            hasLocal &&
                            localPath !== undefined &&
                            (await environment.files.exists(localPath));
                        const filePosition = hasLocalFile
                            ? SpaceDatabase.readFilePosition(localPath, id)
                            : hasLocal
                              ? { epoch: 0, sequence: 0 }
                              : null;

                        let database: DatabaseConnection | undefined;
                        const archive =
                            machine.bucket !== undefined && localPath !== undefined
                                ? new SpaceArchive({
                                      bucket: machine.bucket,
                                      environment,
                                      spaceId: id,
                                      mainPath: localPath,
                                      spaceDirectory: machine.spaceDirectory(id),
                                      databases: () =>
                                          database === undefined
                                              ? Promise.resolve([])
                                              : Space.#listExtraDatabases(
                                                    machine,
                                                    id,
                                                    database,
                                                    localPath,
                                                ),
                                      extraDestination: (name) =>
                                          name.startsWith("buckets/")
                                              ? join(machine.data, name)
                                              : join(machine.spaceDirectory(id), name),
                                      scope: machine.scope,
                                      semaphore: machine.archiveSemaphore,
                                      onFenced: () => {
                                          machine.pool.close(id).catch((error: unknown) =>
                                              machine.scope.captureException(error, {
                                                  isEscaped: true,
                                              }),
                                          );
                                      },
                                  })
                                : undefined;

                        let placed = await machine.directory.snapshot
                            .read(accountObject.placement.table)
                            .findFirst({ where: { space: { id } } });
                        const archiveRead = archive === undefined ? null : await archive.read();

                        // dial the universe when local placement is missing or behind the bucket
                        if (
                            archive !== undefined &&
                            SpaceSource.isStalePlacement({
                                placement:
                                    placed === undefined
                                        ? null
                                        : {
                                              epoch: placed.epoch,
                                              status: placed.status,
                                              servedAt: placed.servedAt ?? null,
                                          },
                                file: filePosition,
                                index: archiveRead?.index ?? null,
                            })
                        ) {
                            placed = await machine.livePlacement(id);
                        }

                        const sourcePlacement =
                            placed === undefined
                                ? null
                                : {
                                      epoch: placed.epoch,
                                      isPrimary: placed.machine.id === machine.id,
                                      isTarget: placed.target?.id === machine.id,
                                      status: placed.status,
                                      servedAt: placed.servedAt ?? null,
                                  };
                        await archive?.open({
                            placement: sourcePlacement,
                            file: filePosition,
                            prepare: async (stagedPath, entry) => {
                                // migrate kernel tables, renew log, and stamp position
                                const staged = await connectBunSqlite(
                                    stagedPath,
                                    spaceSchema.main,
                                    { environment },
                                );
                                try {
                                    await staged.migrate(spaceSchema.main.tables, {
                                        scope: id,
                                    });
                                    await staged.declareApplied(spaceSchema.replicated);
                                    await staged.log.renew();
                                    await SpaceDatabase.writePosition(staged, id, {
                                        epoch: placed?.epoch ?? entry.position.epoch,
                                        sequence: entry.position.sequence,
                                    });
                                } finally {
                                    await staged.close();
                                }
                            },
                        });

                        await databases.create(reference);
                        const openedDatabase = await databases.connect(reference, spaceSchema.main);
                        database = openedDatabase;
                        lifetime.defer(() => openedDatabase.close());
                        if (archive !== undefined) {
                            lifetime.defer(() => archive.abort());
                        }

                        await openedDatabase.migrate(spaceSchema.main.tables, { scope: id });
                        await openedDatabase.declareApplied(spaceSchema.replicated);

                        // ensure a primary database has a valid position row stamped at its placement epoch
                        if (placed?.machine.id === machine.id) {
                            const stored = await SpaceDatabase.readPosition(openedDatabase, id);
                            if (stored === undefined || stored.epoch < placed.epoch) {
                                await SpaceDatabase.writePosition(openedDatabase, id, {
                                    epoch: placed.epoch,
                                    sequence: stored?.sequence ?? 0,
                                });
                            }
                        }

                        // open its blobs in the regional bucket when configured, else locally
                        const blobStorage =
                            machine.bucket === undefined
                                ? await LocalBlobStorage.open(
                                      machine.spaceBlobsDirectory(id),
                                      environment,
                                      { synchronous: "full" },
                                  )
                                : new BucketBlobStorage(
                                      machine.bucket,
                                      `blobs/${id}/`,
                                      environment,
                                      { kind: "none" },
                                  );
                        const blobs = new BlobStore({
                            storage: blobStorage,
                            database: openedDatabase,
                            environment,
                            ...(machine.bucket === undefined
                                ? {}
                                : { graceMilliseconds: ARCHIVE_GRACE_MILLISECONDS }),
                        });
                        const events = new EventStore({
                            environment,
                            blobs,
                            kinds: spaceSchema.kinds,
                            personal: new DatabasePersonalKeyring(
                                openedDatabase,
                                keyring,
                                environment,
                            ),
                        });
                        const providers: readonly (SpaceProvider | StoreProvider)[] = [
                            ...machine.providers,
                            databaseProvider(
                                new SpaceDatabaseHost(
                                    openedDatabase,
                                    reference,
                                    databases.resolve,
                                    spaceSchema,
                                ),
                                stackObject.database,
                            ),
                        ];

                        const space = new Space({
                            id,
                            machine,
                            database: openedDatabase,
                            blobs,
                            events,
                            providers,
                            connectors: machine.connectors,
                            lifetime,
                            universe: await machine.universe(),
                            identities: await machine.identities(),
                            ...(archive === undefined ? {} : { archive }),
                        });

                        // key it, its pages reading their sessions with its keys
                        await space.key();

                        return space;
                    }
                    // close what the open opened when it fails
                    catch (error) {
                        await lifetime.disposeAsync();
                        throw error;
                    }
                },
                { links },
            ),
        );
    }

    /** Start the space's workload once, closing its volume when the start fails. */
    start(): Promise<void> {
        // start it in a span of its own, linked to the triggering pass
        const { machine, id } = this;
        const { environment } = machine;
        this.#starting ??= Telemetry.detach(environment.telemetry, (links) =>
            machine.scope.span(
                "destack.space.start",
                { "destack.space.id": id },
                async () => {
                    try {
                        // start the machine workload serving the space, then record it open
                        this.#instance = await WorkloadInstance.start(spaceWorkload, {
                            environment,
                            sockets: this.#sockets,
                            resources: new ResourceContext().bind(machineSpace, this),
                            callKey: () => this.callKey(),
                            alarm: machine.alarm.alarm(id),
                            ephemeral: machine.memory(id),
                            serverOptions: (handle) => ({
                                environment,
                                authenticate: (request) =>
                                    machine.authenticate(request, handle.id, id),
                                authorizeMachine: (call) => machine.authorizeSpace(call),
                                drainTimeout: DRAIN_TIMEOUT_MILLISECONDS,
                                instance: id,
                                schemas: machine.schemas,
                            }),
                        });
                        await machine.recordOpen(id);
                    }
                    // mark the space down, refuse the requests it runs with why, and close its resources
                    catch (error) {
                        this.health.set("down", `it cannot start: ${Failure.of(error).message}`);
                        this.refusal = this.health.refusal();
                        this.#prepared.reject(this.refusal);
                        await this.#lifetime.disposeAsync();
                        throw error;
                    }
                },
                { links },
            ),
        );

        return this.#starting;
    }

    /** Prepare a start of the space's workload: its role, buckets, forge, remote and jobs. */
    prepare(context: WorkloadContext): Promise<SpaceStart> {
        return this.machine.scope.span(
            "destack.space.prepare",
            { "destack.space.id": this.id },
            async () => {
                // key the space, and serve its buckets over S3 with credentials its root secret derives
                const { machine } = this;
                await this.key();
                const buckets = this.#openBuckets(async (scope) => {
                    const root =
                        scope === this.id
                            ? await this.keystore.deriver(this.database, scope)
                            : undefined;

                    return root === undefined ? undefined : S3Credentials.derive(root, scope);
                });

                // serve the partitions of the account the space is placed in
                const [placed] = await accountObject.Placement.find(
                    this.machine.directory.snapshot,
                    [this.id],
                );

                // start the primary archive before opening migrations, restores, or roots write to disk
                const role = await this.role();
                if (role === "primary" && this.archive !== undefined && !this.archive.isStarted) {
                    if (placed === undefined) {
                        throw MachineError.of(
                            "ARCHIVE_BROKEN",
                            `cannot start archive for primary space '${this.id}': placement is missing`,
                        );
                    }
                    const stored = await SpaceDatabase.readPosition(this.database, this.id);
                    await this.archive.start(this.database, {
                        epoch: placed.epoch,
                        sequence: stored?.sequence ?? 0,
                    });
                }

                // change a primary's tables before the code of a new release reads them
                this.#refused = role === "primary" ? await this.#migrate() : new Map();

                // restore a backup before anything reads the installations or their resources
                if (role === "primary") {
                    await SpaceRestore.resume(this, buckets, async () => {
                        this.#refused = await this.#migrate();
                    });
                }

                // start serving a primary's applied installations, following the forge's references on a building machine
                const { installed, unavailable, rows, failed } =
                    role === "primary"
                        ? await this.installed("machine")
                        : { installed: [], unavailable: [], rows: [], failed: new Map() };
                await this.#root(installed, unavailable);

                // close the start's connections as this start retires
                const connections = new DisposableStack();
                context.defer(() => connections.dispose());
                const waking = new AbortController();
                connections.defer(() => waking.abort());
                this.#wakeFollowers(waking.signal).catch((error: unknown) =>
                    machine.scope.captureException(error, { isEscaped: true }),
                );
                const remote = this.remote();
                const rates =
                    role === "primary" ? await machine.rates() : new Map<string, string>();
                const isMetered = rates.size > 0;
                const start: SpaceStart = {
                    role,
                    context,
                    partitions: this.partitions(placed?.scope),
                    buckets,
                    s3: serveS3(buckets, this.database, machine.environment),
                    remote,
                    // claim names as the space
                    directory: {
                        claim: accountObject.claim,
                        home: RemoteStore.of(remote, Scope.universe.id, Caller.of(this.principal)),
                    },
                    external: this.#openGraphs(),
                    controllers: [
                        (store, binder) => this.reconcile(store, binder),
                        () => this.builds.cache.controller(),
                        ...(isMetered
                            ? [
                                  (store: ObjectStore) =>
                                      new MeterReader(store, {
                                          space: this.id,
                                          measure: (from, to) => this.measure(from, to),
                                          rates,
                                          account: () => this.account(),
                                          traffic: (signal) => machine.traffic.next(signal),
                                      }).controller(),
                              ]
                            : []),
                    ],
                    // append each account's uses of a page an hour at a time, kept while a billing call may retry
                    cursors: isMetered
                        ? [
                              stackObject.reading.cursor("metering", (page) => this.append(page), {
                                  hold: { milliseconds: REQUEST_LIFETIME_MILLISECONDS },
                                  batch: { hours: 1 },
                              }),
                          ]
                        : [],
                    installed,
                    refused: undefined,
                    rows,
                    failed,
                    bootstrap: await Space.#bootstrap(machine),
                    store: Promise.withResolvers(),
                    connections,
                    remotes: new Map(),
                };
                this.#start = start;
                this.#prepared.resolve(start);
                this.#reads = new Map();
                this.#own = undefined;

                return start;
            },
        );
    }

    /** Read the space's declared and remaining applied tables for the backup cursor. */
    async #backupTables(servers: readonly PackageSource[]): Promise<readonly Table[]> {
        // skip decoding tables already declared by the main schema and started servers
        const declared = [
            ...this.database.tables,
            ...servers.flatMap(({ implementation }) =>
                Object.values(implementation.package.objects).flatMap((object) => object.tables),
            ),
        ];
        const others = await DatabaseHandle.applied(this.database, declared);
        const owned = declared.filter((table) => !this.database.replicates(table));

        return [...owned, ...others];
    }

    /** List the declared tables with those of the applied releases, which declare theirs later. */
    async tables(): Promise<readonly Table[]> {
        const main = await SpaceTransfer.main(this, this.id);
        const types = (main?.states ?? []).flatMap((state) => SpaceDatabase.types(state));

        return [...Table.affected(types.flatMap((type) => type.tables)), ...this.database.tables];
    }

    /** Set the main database up for this engine and new releases, answering the ones it refuses. */
    async #migrate(): Promise<ReadonlyMap<Identifier<"installation">, unknown>> {
        // read the main database, none before the space's instantiation
        const { database } = this;
        const snapshot = database.snapshot();
        const main = await Database.mainMaybe(snapshot, this.id);
        if (main === undefined || main.reference === null) {
            return new Map();
        }

        // read the deployed revisions with their live builds
        const rows = await Installation.read(snapshot, this.id);
        const revisions = await snapshot.read(installationRevision.table).findMany({
            where: {
                scope: this.id,
                id: { in: rows.flatMap(({ current }) => (current === null ? [] : [current.id])) },
            },
        });
        const builds = await snapshot.read(build.table).findMany({
            where: {
                scope: this.id,
                id: { in: revisions.map((each) => each.build.id) },
                expiredAt: { isNull: true },
            },
        });

        // find the images the machine runs in place of the deployed ones
        const changed = rows.flatMap((row) => {
            // skip an installation not deployed yet, or without its build, whose tables stay
            const revision = revisions.find((each) => each.id === row.current?.id);
            const built = builds.find((each) => each.id === revision?.build.id);
            if (revision === undefined || built === undefined) {
                return [];
            }
            const deployed = Build.image(built);
            const image = new InstallationTarget(row, this).image(deployed);

            return image === undefined || image === deployed
                ? []
                : [{ installationId: row.id, revision, image }];
        });

        // read what each new release replaces of the states
        const options = { space: this, blobs: this.blobs };
        const changes = await Promise.all(
            changed.map(async ({ installationId, revision, image }) => {
                // describe the image's states
                const { states } = await InstallationTarget.describe(image, options);

                return {
                    installationId,
                    replaced: revision.states[MAIN_DATABASE],
                    added: states[MAIN_DATABASE],
                };
            }),
        );

        // change the tables for every release at once
        const applied = ResourceState.applied(await Database.states(snapshot, main));
        try {
            await this.#change(main, applied, changes);

            return new Map();
        } catch (error) {
            // fail without a release to leave out, or for anything but a refusal
            if (changes.length === 0 || !Failure.isRefusal(error)) {
                throw error;
            }
        }

        // else change them for one release after another, leaving out each one refused
        const refused = new Map<Identifier<"installation">, unknown>();
        let states: readonly Digest[] = applied;
        for (const change of changes) {
            try {
                states = await this.#change(main, states, [change]);
            } catch (error) {
                // fail on anything but a refusal, as the tables may change at the next start
                if (!Failure.isRefusal(error)) {
                    throw error;
                }
                const { message } = Failure.of(error);
                refused.set(
                    change.installationId,
                    MachineError.of(
                        "RELEASE_INVALID",
                        `release is invalid: it cannot change the stored data: ${message}`,
                        { cause: error },
                    ),
                );
            }
        }

        // set them up for the engine alone when every release is refused
        if (refused.size === changes.length) {
            await this.#change(main, applied, []);
        }

        return refused;
    }

    /** Change the main database's tables for releases, answering the states they then meet. */
    async #change(
        main: Database,
        states: readonly Digest[],
        changes: readonly {
            /** The state of the deployed release, absent for one without tables. */
            readonly replaced: Digest | undefined;
            /** The state of the new release, absent for one without tables. */
            readonly added: Digest | undefined;
        }[],
    ): Promise<readonly Digest[]> {
        // take the new states in place of the deployed releases' states
        const { database } = this;
        const replaced = new Set(changes.flatMap((change) => change.replaced ?? []));
        const added = changes.flatMap((change) => change.added ?? []);
        const active = new Set([...states.filter((each) => !replaced.has(each)), ...added]);
        const digests = [...active].toSorted();

        // describe the tables of the new states once
        const { environment, schema: spaceSchema } = this.machine;
        let declared: Promise<(readonly TableState[])[]> | undefined;
        const declare = () =>
            (declared ??= Promise.all(
                digests.map((digest) =>
                    spaceSchema.describeDigest(digest, () =>
                        this.blobs.readJson(digest, ReleaseTypes),
                    ),
                ),
            ).then((described) => spaceSchema.tables(described, database)));

        // skip a database with the stamp of the new states
        const stamp = await SpaceDatabase.stamp(digests, declare, environment);
        if (await database.isStamped(main.id, stamp)) {
            return digests;
        }

        // plan the tables
        const plan = await DatabaseHandle.plan(database, await declare(), main.id);

        // refuse to delete data, which a person approves at a deploy
        const lossy = plan.steps.find((step) => step.risk === "destructive");
        if (lossy !== undefined) {
            throw MachineError.of(
                "RELEASE_INVALID",
                `release is invalid: its change of '${lossy.target}' deletes data: ${lossy.detail}`,
            );
        }
        await database.apply(plan, main.id, this.id, stamp);

        return digests;
    }

    /** Serve one start of the space's workload: its store, installations, gateway and meters. */
    serve(context: WorkloadContext): Promise<{ readonly packages: readonly PackageHandler[] }> {
        return this.machine.scope.span(
            "destack.space.serve",
            { "destack.space.id": this.id },
            async () => {
                // prepare the start, then serve the store and route the installations' calls through the gateway
                const start = await this.prepare(context);
                try {
                    // take the build served before in place of one refused before this start
                    start.installed = start.installed.map((each) =>
                        Installation.isRefused(each.installation) ? (each.previous ?? each) : each,
                    );

                    // start the installations whose builds the machine stores
                    const { servers, handlerClients, serving } = await this.#servers(
                        start.installed,
                        start,
                    );

                    // read applied tables beyond the schema and started servers for the backup cursor
                    const backupTables =
                        start.role === "primary" ? await this.#backupTables(servers) : undefined;
                    const cursors =
                        backupTables === undefined
                            ? []
                            : [(store: ObjectStore) => backupCursor(this, store, backupTables)];

                    // open the store, expecting the rest
                    const store = new SpaceStore(this, start).open(
                        this.#storeServers(servers),
                        handlerClients,
                    );
                    // clear machine-local replicas and leases once the store has declared every installed table
                    if (this.archive?.consumeRestored() === true) {
                        await store.forgetMachine();
                    }
                    const started = Space.#started(serving);
                    store.setPending(Space.#pending(start.rows, started));
                    start.store.resolve(store);

                    return {
                        packages: store.packages,
                        store,
                        control: () =>
                            present(this.#own, "the space's own servers").control(store, cursors),
                    };
                }
                // mark the space down and refuse its waits with why
                catch (error) {
                    this.health.set("down", `it cannot start: ${Failure.of(error).message}`);
                    const refusal = present(this.health.refusal(), "the refusal of a space down");
                    start.store.reject(refusal);
                    start.store.promise.catch(() => undefined);
                    throw error;
                }
            },
            { level: "info" },
        );
    }

    /** The person whose restore is under way, null for none. */
    get restorer(): Subject | null {
        return this.#restorer;
    }

    /** Begin a person's restore, during which the space refuses everyone else. */
    beginRestore(restorer: Subject): void {
        if (this.#restorer === null) {
            this.#opening = Promise.withResolvers();
        }
        this.#restorer = restorer;
    }

    /** End the restore, and answer everyone again. */
    endRestore(): void {
        this.#restorer = null;
        this.#opening.resolve();
    }

    /** Wait until no restore is under way. */
    async awaitOpen(): Promise<void> {
        await (this.#restorer === null ? undefined : this.#opening.promise);
    }

    /** Refuse callers during a restore, except its person's reads and the space's own programs. */
    refuse(
        caller: Pick<AccessContext, "actors" | "subject"> | undefined,
        mode: "read" | "write",
    ): Error | undefined {
        // answer everyone without a restore, and the programs that act for nobody during one
        const { restorer } = this;
        const { actors = [], subject } = caller ?? {};
        const isProgram =
            subject !== undefined &&
            (principal.space.is(subject) ||
                principal.machine.is(subject) ||
                (principal.installation.is(subject) && subject.scope === this.id));
        const isOwn = isProgram && actors.length === 0;
        const isReader = mode === "read" && subject?.id === restorer?.id;
        if (restorer === null || isOwn || isReader) {
            return undefined;
        }

        return MachineError.of(
            "SPACE_UNAVAILABLE",
            `space '${this.id}' is unavailable: being restored`,
            { retryAfter: SPACE_RETRY_MILLISECONDS },
        );
    }

    /** Read the current start's store, once it serves. */
    store(): Promise<ObjectStore> {
        return this.#current().store.promise;
    }

    /** Open a package's release the space runs, or a named version, absent for none. */
    async release(
        view: Snapshot,
        spaceId: Identifier<"space">,
        packageId: PackageId,
        version?: string,
    ): Promise<BuildReader | undefined> {
        // read the installed release and the distribution's
        const { releases } = this.machine.distribution;
        const installed = await this.reader(view, spaceId, packageId, undefined);
        const distributed = releases.get(packageId);
        const isInstalled =
            installed !== undefined &&
            (version === undefined || installed.manifest.package.version === version);

        // open the installed release, unless a value names another version
        if (isInstalled) {
            return installed;
        }
        // pull a named version
        else if (version !== undefined) {
            return this.root(packageId, await this.machine.cache.resolve(packageId, version));
        }
        // pull the distribution's release of a package the space does not install
        else if (distributed !== undefined) {
            return this.root(packageId, distributed.image);
        }
        // run nothing of a package outside the distribution
        else {
            return undefined;
        }
    }

    /** Open the builds of the distribution's releases of the bootstrap packages, by package. */
    static async #bootstrap(machine: Machine): Promise<ReadonlyMap<PackageId, BuildReader>> {
        const packageIds = Object.values(BOOTSTRAP_PACKAGES).map((handle) => handle.id);
        const builds = await Promise.all(
            packageIds.map((packageId) => machine.cache.build(packageId)),
        );

        return new Map(packageIds.map((packageId, index) => [packageId, nth(builds, index)]));
    }

    /** List the start's servers: the stack's, access's and settings', then the installed ones. */
    #storeServers(installed: readonly PackageSource[]): readonly PackageSource[] {
        // read each installed server once, serving its definition as a static one
        const start = this.#current();
        const reads = installed.map(
            (server) => [server, this.#reads.get(server) ?? this.#readServer(server)] as const,
        );
        this.#reads = new Map(reads);

        // build the own servers again once the servers providing, binding or provisioning change
        const over = reads.filter(([, read]) => read.isProviding).map(([server]) => server);
        const earlier = this.#own;
        const built =
            earlier !== undefined &&
            earlier.over.length === over.length &&
            earlier.over.every((server, index) => server === over[index])
                ? earlier
                : {
                      over,
                      ...new SpaceStore(this, start).servers(
                          installed.map((each) => each.implementation),
                          reads.map(([, read]) => read.package),
                      ),
                  };
        this.#own = built;
        const own = built.servers;

        // serve a primary's installed packages beside its own, a standby its own alone
        return start.role === "primary" ? [...own, ...reads.map(([, read]) => read.server)] : own;
    }

    /** Read an installed server: its types, the handled ones in place, and its resolved server. */
    #readServer(served: PackageSource): ServerRead {
        // read the package's definition once, serving it as a static one
        const { implementation: server } = served;
        const context = served.kind === "installation" ? served.server : undefined;
        const definition = server.definition(PackageContext.of(context, this.blobs));
        const resolved: PackageServer = { ...server, definition: () => definition };

        // list the package's types, the handled ones in place, whose resources the stack provisions
        const handled = definition.objects ?? [];
        const objects = Object.values(server.package.objects).map(
            (type) => handled.find((each) => each.same(type)) ?? type,
        );

        return {
            package: { objects, providers: server.providers },
            server: { ...served, implementation: resolved },
            isProviding:
                server.providers.length > 0 ||
                server.bindingKinds.length > 0 ||
                objects.some((type) => Provisioned.is(type)),
        };
    }

    /** List every additional SQLite database and app bucket catalogue of this space. */
    static async #listExtraDatabases(
        machine: Machine,
        id: Identifier<"space">,
        database: DatabaseConnection,
        mainPath: string,
    ): Promise<{ readonly path: string; readonly filePath: string }[]> {
        // resolve additional SQLite databases from the space's database resource table
        const spaceDirectory = machine.spaceDirectory(id);
        const found: { readonly path: string; readonly filePath: string }[] = [];
        const databases = await database
            .select({
                id: stackObject.database.table.id,
                reference: stackObject.database.table.reference,
            })
            .from(stackObject.database.table)
            .where(isNotNull(stackObject.database.table.reference));
        for (const row of databases) {
            if (row.reference === null) {
                continue;
            }
            const filePath = localDatabasePath(machine.databases, row.reference);
            if (filePath === undefined || filePath === mainPath) {
                continue;
            }
            const relativePath = relative(spaceDirectory, filePath);
            if (relativePath === "" || relativePath.startsWith("..")) {
                throw MachineError.of(
                    "ARCHIVE_BROKEN",
                    `declared database '${row.id}' at '${filePath}' lies outside space directory '${spaceDirectory}'`,
                );
            }
            found.push({ path: relativePath, filePath });
        }

        // include each declared app bucket's SQLite catalogue below <spaceDirectory>/buckets/
        const buckets = await database
            .select({ id: stackObject.bucket.table.id })
            .from(stackObject.bucket.table);
        for (const row of buckets) {
            found.push({
                path: `buckets/${row.id}/bucket.db`,
                filePath: join(machine.data, "buckets", row.id, "bucket.db"),
            });
        }

        return found;
    }

    /** Open the space's buckets once at its own S3 origin. */
    #openBuckets(
        credentials: (scope: string) => Promise<S3Credentials | undefined>,
    ): CatalogueBucketHost {
        // answer S3 at the listener's port below the space's own host name
        const endpoint = new URL(this.machine.endpoint);
        endpoint.hostname = S3Origin.format(this.id, LOOPBACK_DOMAIN);
        const regional = this.machine.bucket;
        this.#buckets ??= this.#lifetime.use(
            new CatalogueBucketHost({
                directory: join(this.machine.data, "buckets"),
                endpoint,
                region: S3_REGION,
                credentials,
                environment: this.machine.environment,
                ...(regional === undefined
                    ? {}
                    : {
                          blobs: (target) =>
                              new BucketBlobStorage(
                                  regional,
                                  `buckets/${this.id}/${target.bucketId}/`,
                                  this.machine.environment,
                                  { kind: "none" },
                              ),
                          graceMilliseconds: ARCHIVE_GRACE_MILLISECONDS,
                          onWrite: () => this.archive?.notify(),
                          beforeWrite: async () => {
                              await this.archive?.checkLease();
                          },
                      }),
            }),
        );

        return this.#buckets;
    }

    /** List the space's resources with content beside its database, by type and name. */
    async resources(
        buckets: CatalogueBucketHost = this.#current().buckets,
    ): Promise<SpaceResource[]> {
        // read the resources of each type whose content a provider copies
        const providers = this.resourceProviders(buckets);
        const snapshot = this.database.snapshot();
        const resources: SpaceResource[] = [];
        for (const object of providers.objects()) {
            // pass over email addresses, which have no content of their own
            if (object.same(stackObject.mail)) {
                continue;
            }
            const rows = await snapshot
                .read(object.table)
                .findMany({ where: { scope: this.id }, orderBy: { name: "asc" } });
            for (const row of rows) {
                // pass over the space's own database, and a resource without content yet
                if (row.provider === SPACE_PROVIDER || row.reference === null) {
                    continue;
                }

                // read its applied states
                const { kind, snapshot: snapshotter } = providers.snapshotting(
                    object,
                    row.provider,
                );
                const applied = ResourceState.applied(
                    await ResourceState.read(snapshot, object, row),
                );
                const states = await Promise.all(
                    applied.map((digest) => this.blobs.readJson(digest, kind.provisioned.state)),
                );
                resources.push({
                    reference: object.reference(this.id, row.id),
                    name: row.name,
                    record: ResourceRecord.of(kind, row),
                    states,
                    snapshotter,
                });
            }
        }

        return resources;
    }

    /** Index the providers of the space's resources over its buckets. */
    resourceProviders(buckets: CatalogueBucketHost = this.#current().buckets): ProviderIndex {
        return new ProviderIndex(this.machine.id, [
            bucketProvider(buckets, bucket),
            ...this.providers.filter((each): each is SpaceProvider => !("connect" in each)),
        ]);
    }

    /** Open the graphs of the space's builds once, each attached to its build. */
    #openGraphs(): GraphIndex {
        this.#graphs ??= this.#lifetime.use(
            new GraphIndex(this.database, this.builds, this.machine.environment.files),
        );

        return this.#graphs;
    }

    /** Read what the space used over an interval, with the traffic the machine counted for it. */
    async measure(from: number, to: number): Promise<Measurement[]> {
        const { database, buckets, machine } = this;

        return [
            ...(await Measurement.instances(database, from, to, INSTANCE_GIGABYTES)),
            ...(await Measurement.databases(database, (reference) =>
                machine.databases.bytes(reference),
            )),
            ...(await Measurement.buckets(database, (bucketId) => buckets.bytes({ bucketId }))),
            ...Traffic.measurements(machine.traffic.take()),
        ];
    }

    /** Read the current start with its store, once it serves. */
    async ready(): Promise<{
        readonly start: SpaceStart;
        readonly store: ObjectStore;
    }> {
        const start = this.#start ?? (await this.#prepared.promise);

        return { start, store: await start.store.promise };
    }

    /** Take the gateway, once the store serves. */
    async gateway(): Promise<Gateway> {
        await this.ready();

        return this.#gateway;
    }

    /** Send an installation's call out through the gateway. */
    async #egress(caller: EgressCaller, request: Request): Promise<Response> {
        return (await this.gateway()).send(caller, request);
    }

    /** Run an installation's handlers in an isolate, their calls sent through the gateway. */
    #handlerClient(
        row: Installation,
        server: ServerContext,
        declarations: readonly graph.Declaration[],
    ): ObjectHandlerClient {
        return new ObjectHandlerClient({
            server,
            declarations,
            send: async (request) => (await this.gateway()).handle(row.id, request),
        });
    }

    /** Find what renders an installation's views in process, starting it on first use. */
    async views(
        installationId: Identifier<"installation">,
    ): Promise<WorkloadImplementation["view"]> {
        // find the served run for this installation and start its views lazily
        const runs = this.#runs?.runs;
        if (runs === undefined) {
            return undefined;
        }
        for (const run of runs.values()) {
            if (
                run.installationId === installationId &&
                run.outcome.kind !== "failed" &&
                run.outcome.views !== undefined
            ) {
                return await run.outcome.views();
            }
        }

        return undefined;
    }

    /** The space as a principal. */
    get principal(): Subject {
        return principal.space.reference(Scope.universe.id, this.id);
    }

    /** Start the space's identity where the directory places it here, then key its columns. */
    key(): Promise<void> {
        // start the space's keys in its span
        return this.machine.scope.span(
            "destack.space.key",
            { "destack.space.id": this.id },
            async () => {
                // start the identity of a space placed here
                const { keystore } = this;
                if ((await this.role()) === "primary") {
                    await keystore.start(this.database, this.id);
                }

                // key the space's sensitive columns with its identity's column key, once its keys live here
                if (await keystore.hasKeys(this.database, this.id)) {
                    await keystore.key(this.database, this.id);
                }
                this.#identities.clear();
            },
        );
    }

    /** Read the space's identity, refusing a space without keys on this machine. */
    async identity(): Promise<Deriver> {
        const kept = await this.keystore.deriver(this.database, this.id);

        return present(kept, `the keys of ${this.id}, which this machine keeps`);
    }

    /** Read the key the space's identity derives for fingerprinting sensitive call inputs. */
    async callKey(): Promise<CryptoKey> {
        return CallKey.of(await this.identity(), this.machine.environment.crypto);
    }

    /** Read the space's live installations and what each one's targeted revision requires. */
    async requirements(reader: Pick<Snapshot, "read">): Promise<{
        readonly installed: readonly Installation[];
        readonly requirements: readonly PackageRequirement[];
    }> {
        // read the live installations and their targeted revisions
        const rows = await reader.read(installation.table).findMany({ where: { scope: this.id } });
        const installed = rows.filter((row) => row.deletedAt === null);

        // read the targeted revisions' requirements
        const targeted = installed.flatMap((row) => (row.desired === null ? [] : [row.desired.id]));
        const revisions = await reader
            .read(installationRevision.table)
            .findMany({ where: { id: { in: targeted } } });

        // list the packages each one requires, leaving out the space's own
        const own = new Set<PackageId>(Object.values(BOOTSTRAP_PACKAGES).map((each) => each.id));
        const requirements: PackageRequirement[] = [];
        for (const row of installed) {
            const revision = revisions.find((each) => each.id === row.desired?.id);
            if (revision !== undefined) {
                const required = Installation.requires(row, revision);
                requirements.push(...required.filter((each) => !own.has(each.package.id)));
            }
        }

        return { installed, requirements };
    }

    /** Read the live installations of required packages and the unmet requirements. */
    async meet(
        reader: Pick<Snapshot, "read">,
        requirements: readonly PackageRequirement[],
    ): Promise<{
        readonly installed: readonly Installation[];
        readonly missing: readonly PackageRequirement[];
    }> {
        // read the space's live installations of the required packages alone
        const packages = [...new Set(requirements.map((each) => each.package.id))];
        const rows = await reader.read(installation.table).findMany({
            where: { scope: this.id, packageId: { in: packages } },
        });
        const installed = rows.filter((row) => row.deletedAt === null);

        // list the unmet requirements, except the space's own packages
        const own = new Set<PackageId>(Object.values(BOOTSTRAP_PACKAGES).map((each) => each.id));
        const missing = requirements.filter(
            (requirement) =>
                !own.has(requirement.package.id) &&
                !installed.some((row) => row.packageId === requirement.package.id),
        );

        return { installed, missing };
    }

    /** Read the release a package runs at a revision, null for none. */
    runningRelease(
        packageId: PackageId,
        installed: Installation | undefined,
        revision: InstallationRevision | undefined,
    ): string | null {
        // read the machine's release for one following the distribution, as its code runs
        const isDistributed =
            installed === undefined || new InstallationTarget(installed, this).isDistribution;
        const distributed = isDistributed
            ? this.machine.distribution.release(packageId)?.package.version
            : undefined;

        // read its revision's release otherwise, else the one it pins
        const pinned = installed?.source.kind === "release" ? installed.source.version : undefined;

        return distributed ?? revision?.release ?? pinned ?? null;
    }

    /** Read the release each package runs, else targets, else would run, null for none. */
    async releases(
        reader: Pick<Snapshot, "read">,
        packageIds: readonly PackageId[],
    ): Promise<Record<string, string | null>> {
        // read nothing for no packages
        if (packageIds.length === 0) {
            return {};
        }

        // read the live installations of the packages, and the revisions they run, else target
        const found = await reader.read(installation.table).findMany({
            where: { scope: this.id, packageId: { in: [...packageIds] } },
        });
        const rows = found.filter((row) => row.deletedAt === null);
        const revisionIds = rows.flatMap((row) => {
            const running = Installation.revision(row) ?? row.desired;

            return running === null ? [] : [running.id];
        });
        const revisions = await reader
            .read(installationRevision.table)
            .findMany({ where: { scope: this.id, id: { in: revisionIds } } });

        // read the release of each
        return Object.fromEntries(
            packageIds.map((packageId) => {
                // find its installation and the revision it runs, else targets
                const row = rows.find((each) => each.packageId === packageId);
                const running =
                    row === undefined ? null : (Installation.revision(row) ?? row.desired);
                const revision = revisions.find((each) => each.id === running?.id);

                return [packageId, this.runningRelease(packageId, row, revision)];
            }),
        );
    }

    /** Read the image a package runs: the deployed one, else its linked release's. */
    async running(
        snapshot: Pick<Snapshot, "read">,
        packageId: PackageId,
        installed: Installation | undefined,
    ): Promise<Digest | undefined> {
        // read the release the machine carries for one following the distribution
        const deployed = installed === undefined ? null : Installation.revision(installed);
        if (installed !== undefined && deployed !== null) {
            return new InstallationTarget(installed, this).isDistribution
                ? this.machine.cache.require(packageId).image
                : (await InstallationRevision.build(snapshot, deployed.id)).image;
        }

        return this.machine.distribution.builtins.get(packageId)?.image;
    }

    /** Read the image a package runs, else the one its installation targets or selects. */
    async image(
        snapshot: Pick<Snapshot, "read">,
        scope: Identifier<"space">,
        packageId: PackageId,
        installationId: Identifier<"installation"> | undefined,
    ): Promise<Digest | undefined> {
        // read the image it runs, none for a package the space neither installs nor links
        const found = await this.#installed(snapshot, scope, packageId, installationId);
        const running = await this.running(snapshot, packageId, found);
        if (found === undefined) {
            return running;
        }
        const target = new InstallationTarget(found, this);

        // read the release the machine carries for one following the distribution
        if (target.isDistribution) {
            return this.machine.cache.require(packageId).image;
        }
        // read the image of the revision it targets before its first deploy
        else if (Installation.revision(found) === null && found.desired !== null) {
            return (await InstallationRevision.build(snapshot, found.desired.id)).image;
        }
        // read the image it runs, or the linked release until a revision replaces it
        else if (running !== undefined) {
            return running;
        }
        // resolve a planned installation's release or channel, none while it is unpublished
        else if (found.source.kind === "release" || found.source.kind === "channel") {
            const { target: resolved } = await target.resolve(snapshot);
            const release = await resolved?.release(snapshot);

            return release?.image;
        }

        // refuse an installation following nothing yet
        throw InstallationError.of(
            "INSTALLATION_NOT_FOUND",
            "installation in this space following a build of this package not found",
        );
    }

    /** Read a package's one installation in a scope, refusing several unless one is named. */
    async #installed(
        snapshot: Pick<Snapshot, "read">,
        scope: Identifier<"space">,
        packageId: PackageId,
        installationId: Identifier<"installation"> | undefined,
    ): Promise<Installation | undefined> {
        // read the package's installations
        const installed = await snapshot.read(installation.table).findMany({
            where: {
                scope,
                packageId,
                ...(installationId === undefined ? {} : { id: installationId }),
            },
        });
        if (installed.length > 1) {
            throw InstallationError.of(
                "TARGET_BLOCKED",
                "cannot pick an installation: several installations in this space follow builds of this package",
            );
        }

        return installed[0];
    }

    /** Read the build a package's installation runs, else its linked or selected release. */
    async reader(
        snapshot: Pick<Snapshot, "read">,
        scope: Identifier<"space">,
        packageId: PackageId,
        installationId: Identifier<"installation"> | undefined,
    ): Promise<BuildReader | undefined> {
        const image = await this.image(snapshot, scope, packageId, installationId);

        return image === undefined ? undefined : this.root(packageId, image);
    }

    /** Run an export of a package the space runs once, on the machine's preferred runtime. */
    async runExport(
        packageId: PackageId,
        { subpath, name }: ExportReference,
        input: readonly JsonValue[],
        imports: Readonly<Record<string, RunImport>>,
        account: string,
    ): Promise<JsonValue> {
        // find the package's build, refusing one the space does not run
        const snapshot = this.database.snapshot();
        const installed = await this.#installed(snapshot, this.id, packageId, undefined);
        const image = await this.running(snapshot, packageId, installed);
        if (image === undefined) {
            throw InstallationError.of(
                "INSTALLATION_NOT_FOUND",
                `running installation of package '${packageId}' in this space not found`,
            );
        }

        // share the isolate of a publisher's release, and separate the accounts in any other build
        const isShared =
            !this.#unshared.has(packageId) &&
            (await this.machine.cache.isPublished(packageId, image));
        const reader = await this.root(packageId, image);
        try {
            return await this.runBuildExport(
                image,
                reader,
                { subpath, name },
                input,
                imports,
                isShared ? null : account,
            );
        } catch (error) {
            // leave the shared isolates of a package after one ended, as this space may be the cause
            if (isShared && MachineError.is(error, "ISOLATE_UNAVAILABLE")) {
                this.#unshared.add(packageId);
                this.machine.scope.log.warn("destack.isolate.ended", {
                    "destack.space.id": this.id,
                    "destack.package.id": packageId,
                });
            }
            throw error;
        }
    }

    /** Run an export of an image's build once, on the machine's preferred runtime. */
    async runBuildExport(
        image: Digest,
        reader: BuildReader,
        { subpath, name }: ExportReference,
        input: readonly JsonValue[],
        imports: Readonly<Record<string, RunImport>>,
        account: string | null,
    ): Promise<JsonValue> {
        // find the module of the export on the runtime
        const { runtime } = this.machine;
        const exported = present(
            (await reader.exports(runtime.name))[subpath],
            `the ${runtime.name} export ${subpath} of ${reader.manifest.package.name}`,
        );

        return await runtime.run(image, exported.path, name, input, imports, account);
    }

    /** Resolve an installation's value of each space setting its build declares, by setting key. */
    async settings(
        connection: DatabaseConnection,
        declarations: readonly graph.Declaration[],
        installationId: Identifier<"installation">,
    ): Promise<Record<string, JsonValue>> {
        // resolve each space setting the build declares for the installation
        const target = { scope: this.id, installation: installationId };
        const placed = Setting.list(declarations).filter(
            (each) => each.definition.scope === "space",
        );
        const resolved = await Promise.all(
            placed.map(async (each): Promise<[string, JsonValue]> => [
                DeclarationReference.key(each.reference),
                schema
                    .json()
                    .parse((await SettingValue.resolve(connection.snapshot(), each, target)).value),
            ]),
        );

        return Object.fromEntries(resolved);
    }

    /** Report whether the space's machine loads an image from here. */
    async isLoadable(image: Digest): Promise<boolean> {
        return (await this.#storeOf(image)) !== undefined;
    }

    /** Pull an image with the builds it loads into the machine's builds once. */
    pull(packageId: PackageId, image: Digest, has: BuildPull["has"] = []): Promise<BuildImage> {
        // take an image pulled or pulling already
        const known = this.#pulled.get(image);
        if (known !== undefined) {
            return known;
        }

        // deduplicate concurrent pulls of the same image so evicted images pull again
        const pulling = this.#pull(packageId, image, has);
        this.#pulled.set(image, pulling);
        void pulling
            .finally(() => {
                if (this.#pulled.get(image) === pulling) {
                    this.#pulled.delete(image);
                }
            })
            .catch(() => undefined);

        return pulling;
    }

    /** Pull a published image from its forge, or copy one that the space built. */
    async #pull(packageId: PackageId, image: Digest, has: BuildPull["has"]): Promise<BuildImage> {
        // find the store that has it
        const { builds, cache } = this.machine;
        const root = { kind: "image", digest: image } as const;
        const store = await this.#storeOf(image);

        // pull a published image from its forge
        if (store === undefined) {
            await cache.pull(packageId, root, undefined, has);
        }
        // copy an image that the space built
        else if (store === this.builds) {
            await builds.pull(this.builds, root, packageRuntime.RUNTIMES, BuildOrigin.machine, has);
        }

        return await builds.image(image);
    }

    /** Find the store to load an image from: the machine's, else the space's for its own builds. */
    async #storeOf(image: Digest): Promise<BuildStore | undefined> {
        // prefer the machine's store
        const { builds } = this.machine;
        const root = { kind: "image", digest: image } as const;
        if (await builds.isLoadable(root, packageRuntime.RUNTIMES)) {
            return builds;
        }

        // use the space's store for an image that one of its builds made
        const built = await this.database
            .snapshot()
            .read(build.table)
            .findFirst({
                where: {
                    scope: this.id,
                    expiredAt: { isNull: true },
                    state: "succeeded",
                    runner: { isNotNull: true },
                    image,
                },
            });

        return built !== undefined && (await this.builds.isLoadable(root, packageRuntime.RUNTIMES))
            ? this.builds
            : undefined;
    }

    /** Pull an image and open its dependency builds, shared across spaces via BuildCache. */
    async dependencies(packageId: PackageId, image: Digest): Promise<readonly BuildReader[]> {
        // pull through this space, as another space's pull may wait for this one to serve
        const pulled = await this.pull(packageId, image);

        return this.machine.cache.image(image).readers(async () => {
            const digests = Object.keys(pulled.builds).filter((digest) => digest !== pulled.root);
            const builds = await Promise.all(
                digests.map(
                    async (digest) => await this.machine.builds.contents(Digest.parse(digest)),
                ),
            );

            return builds.filter((each) => BuildManifest.isPackage(each.manifest));
        });
    }

    /** Open the root build of an image already on this machine, absent without pulling. */
    async localRoot(image: Digest): Promise<BuildReader | undefined> {
        if (!(await this.isLoadable(image))) {
            return undefined;
        }
        const opened = await this.machine.builds.image(image);

        return this.machine.cache
            .image(image)
            .root(() => this.machine.builds.contents(opened.root));
    }

    /** Open the root build of an image, pulling it onto this machine first when absent. */
    async root(packageId: PackageId, image: Digest): Promise<BuildReader> {
        // pull through this space, as another space's pull may wait for this one to serve
        const pulled = await this.pull(packageId, image);

        return this.machine.cache
            .image(image)
            .root(() => this.machine.builds.contents(pulled.root));
    }

    /** Read a package's build: the space's own, else a published one listed from its forge. */
    async read(packageId: PackageId, manifest: Digest): Promise<BuildReader> {
        // read the space's own build
        if (await this.builds.contains(manifest)) {
            return await this.builds.contents(manifest);
        }

        // list a published build's manifest once
        if ((await this.machine.builds.find(manifest)) === undefined) {
            await this.machine.cache.pull(packageId, { kind: "manifest", digest: manifest }, []);
        }

        return await this.builds.contents(manifest);
    }

    /** Map an image's imports for a runtime once, shared across spaces via BuildCache. */
    imports(image: Digest, runtime: packageRuntime.Runtime, base: string): Promise<ImportMap> {
        const key = `${runtime} ${base}`;

        return this.machine.cache.image(image).importMap(key, async () => {
            // link the image's builtins, as its tree does
            const hosted = await this.builds.host(await this.builds.image(image));

            // open the image's builds in one batch and map their exports
            const imageBuilds = BuildImage.builds(hosted);
            const builds = { "destack.build.count": imageBuilds.length };

            return await this.machine.scope.span("destack.build.imports", builds, async () => {
                const readers = await this.builds.readers(imageBuilds, ["exports"]);

                return await BuildImage.imports(hosted, runtime, base, (digest) =>
                    Promise.resolve(present(readers.get(digest), `build '${digest}'`)),
                );
            });
        });
    }

    /** Read the digest of an image linked to the machine's platform, which its pages run. */
    link(image: Digest): Promise<Digest> {
        return this.machine.cache.image(image).link(async () => {
            const hosted = await this.builds.host(await this.builds.image(image));

            return await BuildImage.digest(hosted, this.machine.environment.crypto);
        });
    }

    /** Report whether this space can be evicted without interrupting active work. */
    async isIdle(): Promise<boolean> {
        // log a changed blocker reason once per transition
        const reason = await this.#blocker();
        if (reason !== undefined) {
            if (reason !== this.#lastBlocker) {
                this.#lastBlocker = reason;
                this.machine.scope.log.info("destack.space.idle.blocked", {
                    "destack.space.id": this.id,
                    "destack.space.reason": reason,
                    "destack.space.open_ms": this.machine.clock.now() - this.#openedAt,
                });
            }

            return false;
        }
        this.#lastBlocker = undefined;

        return true;
    }

    /** Report why this space cannot be evicted, absent when idle. */
    async #blocker(): Promise<SpaceIdleBlocker | undefined> {
        // check in-memory activity first
        if (this.#inFlight > 0) {
            return "in-flight";
        } else if (this.#reconciling > 0) {
            return "reconciling";
        } else if (this.archive?.isDirty === true) {
            return "archive-dirty";
        } else if (this.machine.isRunningJob(this.id)) {
            return "running-job";
        }

        // never idle-evict a standby transfer target or a leaving space
        if ((await this.role()) !== "primary") {
            return "role";
        }
        const dueAt = this.machine.alarm.nextDue(this.id);
        if (dueAt !== undefined && dueAt <= this.machine.clock.now()) {
            return "alarm-due";
        }

        // query failed instances and behind followers without side effects
        const instances = await this.database
            .snapshot()
            .read(instance.table)
            .findMany({ where: { scope: this.id } });
        if (instances.some((each) => each.status === "failed")) {
            return "failed-instance";
        }
        const { sequence } = await this.database.log.position();
        if (await this.machine.followers.hasBehind(this.id, sequence)) {
            return "behind-follower";
        }

        return undefined;
    }

    /** Report a build the space cannot serve, once per failure. */
    #reportFailed(
        row: Pick<Installation, "id" | "name">,
        description:
            | "its build did not open"
            | "its release cannot change its tables"
            | "its server did not load"
            | "its server did not start",
        error: unknown,
    ): void {
        // leave a failure the installation reported last
        const failure = [description, Failure.of(error).message].join(": ");
        if (this.#failed.get(row.id) === failure) {
            return;
        }
        this.#failed.set(row.id, failure);

        // report it with its cause
        const { name } = row;
        TelemetryScope.of(
            import.meta.destack.package,
            this.machine.environment.telemetry,
        ).captureException(
            new Error(`cannot serve installation '${name}': ${description}`, { cause: error }),
            { isEscaped: true },
        );
    }

    /** Read the space's role on this machine. */
    async role(): Promise<SpaceRole> {
        // read the space's placement and the epoch stored in its own database
        const placed = await this.machine.directory.snapshot
            .read(accountObject.placement.table)
            .findFirst({ where: { space: { id: this.id } } });
        const storedPosition = await SpaceDatabase.readPosition(this.database, this.id);
        const storedEpoch = storedPosition?.epoch;

        // decide the role of a placed space: a machine the directory calls primary never destroys it
        if (placed?.machine.id === this.machine.id) {
            return "primary";
        } else if (
            placed?.target?.id === this.machine.id &&
            (storedEpoch === undefined || storedEpoch >= placed.epoch)
        ) {
            return "standby";
        }

        // leave once it moved to a later epoch or was deleted, and refuse it without a placement
        const isGone =
            placed === undefined
                ? await this.#isDeleted()
                : storedEpoch === undefined || storedEpoch <= placed.epoch;
        if (!isGone) {
            throw MachineError.of(
                "PLACEMENT_UNAVAILABLE",
                `'${this.id}' is unavailable: not placed yet`,
                {
                    retryAfter: SPACE_RETRY_MILLISECONDS,
                },
            );
        }

        return "leaving";
    }

    /** Report whether its row says it is deleted, or is gone with every installation. */
    async #isDeleted(): Promise<boolean> {
        // read its row, which the universe removes once the machine uninstalled everything
        const snapshot = this.database.snapshot();
        const row = await snapshot
            .read(accountObject.space.table)
            .findFirst({ where: { id: this.id } });
        const installed = await snapshot
            .read(installation.table)
            .findFirst({ where: { scope: this.id } });
        const [served] = await Scope.read(snapshot, [this.id]);

        return row === undefined
            ? served !== undefined && installed === undefined
            : row.deletedAt !== null;
    }

    /** Watch the tables `#isDeleted` reads, invoking `onChange` once now and after each commit. */
    async watchDeletion(onChange: () => Promise<void>, signal: AbortSignal): Promise<void> {
        // capture generation before the initial check so no commit passes unseen
        const watched = [accountObject.space.table, installation.table, Scope.table];
        const names = new Set(watched.map((table) => table[TABLE].sqlName));
        let generation = this.database.state.commits.generation;
        await onChange();

        // reconcile again after each commit to the space row, installations or scope table
        while (!signal.aborted) {
            await this.database.log.waitUntil(
                async (tables) => [...tables].some((name) => names.has(name)),
                signal,
                { generation, tables: watched },
            );
            if (signal.aborted) {
                return;
            }
            generation = this.database.state.commits.generation;
            await onChange();
        }
    }

    /** Destroy a leaving space here: its resources, events, blobs, builds, keys and volume. */
    destroy(): Promise<void> {
        return this.machine.scope.span(
            "destack.space.destroy",
            { "destack.space.id": this.id },
            async () => {
                // require a leaving start
                const start = this.#current();
                if (start.role !== "leaving") {
                    throw new TypeError(
                        `space '${this.id}' cannot be destroyed as '${start.role}'`,
                    );
                }

                // stop the instance, which closes each start's connections
                await this.#instance?.close();

                // snapshot a deleted or moved space into the regional bucket before destroying extra resources
                const isDeleted = await this.#isDeleted();
                if (this.archive !== undefined) {
                    const isArchiveClean = await this.archive.close();
                    if (!isArchiveClean && !this.archive.isFenced) {
                        throw MachineError.of(
                            "ARCHIVE_BROKEN",
                            `cannot destroy space '${this.id}': final archive flush did not complete`,
                        );
                    }
                }
                // tag a deleted or cross-region moved archive so regional purge removes it after retention
                if (this.archive !== undefined) {
                    const [placed] = await accountObject.Placement.find(
                        this.machine.directory.snapshot,
                        [this.id],
                    );
                    let mark:
                        | { readonly tag: "deleted" | "moved"; readonly epoch: number }
                        | undefined;
                    if (isDeleted) {
                        const stored = await SpaceDatabase.readPosition(this.database, this.id);
                        mark = {
                            tag: "deleted",
                            epoch: present(
                                placed?.epoch ?? stored?.epoch,
                                `the epoch of deleted space '${this.id}'`,
                            ),
                        };
                    }
                    // mark the archive moved when the space left this region at a newer epoch
                    else if (placed !== undefined && placed.machine !== this.machine.id) {
                        const movedEpoch = await this.#movedEpoch(placed);
                        if (movedEpoch !== undefined) {
                            mark = { tag: "moved", epoch: movedEpoch };
                        }
                    }
                    if (mark !== undefined) {
                        const stored = await SpaceDatabase.readPosition(this.database, this.id);
                        await this.archive.tag(
                            { epoch: mark.epoch, sequence: (stored?.sequence ?? 0) + 1 },
                            mark.tag,
                        );
                    }
                }

                // destroy each resource this machine provisioned apart from the main database
                const providers = new ProviderIndex(
                    this.machine.id,
                    new SpaceStore(this, start).providers(),
                    [],
                );
                for (const object of providers.objects()) {
                    const rows = await this.database
                        .select()
                        .from(object.table)
                        .where(and(object.inScope(this.id), isNotNull(object.table.reference)));
                    const here = rows.filter(
                        (each) =>
                            each.provider !== SPACE_PROVIDER && each.machineId === this.machine.id,
                    );
                    for (const row of here) {
                        await providers.destroy(
                            present(row.provider, `the provider of ${row.id}`),
                            row,
                        );
                    }
                }

                // destroy the resources restored here
                await SpaceTransfer.forgetRestores(this.database, providers, this.id, undefined);

                // keep regional S3 blobs intact for 30-day soft delete; clear local blobs on personal computers
                if (this.machine.bucket === undefined) {
                    await this.blobs.clear();
                }
                await this.builds.clear();
                this.keystore.forget(this.id);

                // close and delete the space's database and blobs
                await this.#lifetime.disposeAsync();
                await this.machine.recordClosed(this.id);
                this.health.set("stopped", "the space closed");
                await this.machine.deleteSpace(this.id);
            },
        );
    }

    /** Return the epoch to mark moved when the space left this region, else undefined. */
    async #movedEpoch(placed: {
        readonly machine: Identifier<"machine">;
        readonly epoch: number;
    }): Promise<number | undefined> {
        // read both machines from the directory to compare their regions
        const [ownRow, targetRow] = await Promise.all([
            this.machine.directory.snapshot
                .read(accountObject.machine.table)
                .findFirst({ where: { id: this.machine.id } }),
            this.machine.directory.snapshot
                .read(accountObject.machine.table)
                .findFirst({ where: { id: placed.machine } }),
        ]);
        if (ownRow?.kind !== "managed") {
            return undefined;
        }
        if (ownRow.region?.id === undefined) {
            throw MachineError.of(
                "ARCHIVE_BROKEN",
                `cannot check move region for space '${this.id}': machine region is missing in directory`,
            );
        }
        if (targetRow?.kind === "managed" && targetRow.region?.id === undefined) {
            throw MachineError.of(
                "ARCHIVE_BROKEN",
                `cannot check move region for space '${this.id}': target machine region is missing in directory`,
            );
        }

        // skip moves within the same region
        if (ownRow.region.id === targetRow?.region?.id) {
            return undefined;
        }

        // mark moved only when this region's bucket still has an untagged earlier epoch
        const existing = await this.archive?.read();
        const current = existing?.index.current;
        if (
            current === null ||
            current === undefined ||
            current.tag !== undefined ||
            current.position.epoch >= placed.epoch
        ) {
            return undefined;
        }

        return placed.epoch;
    }

    /** Read the account the space is placed in. */
    async account(): Promise<Identifier<"account">> {
        const [placed] = await accountObject.Placement.find(this.machine.directory.snapshot, [
            this.id,
        ]);

        return schema
            .identifier("account")
            .parse(present(placed, `the placement of ${this.id}`).scope);
    }

    /** Report whether a caller is Home of this space or of its person's own, as published. */
    async canApprove(caller: AccessContext): Promise<boolean> {
        // require Home acting for a person
        const actor = nth(caller.actors, 0);
        const person = caller.subject;
        if (!principal.user.is(person) || !(await this.#isHome(actor))) {
            return false;
        }

        // read the package that the universe installs as Home
        const record = await accountObject.Space.read(this.database.snapshot(), this.id);
        const expected = record.installations.find(
            ({ name }) => name === accountObject.HOME_INSTALLATION,
        )?.packageId;
        if (expected === undefined) {
            return false;
        }

        // allow any build of Home in the person's own space
        const own = accountObject.Account.home(accountObject.Account.personal(person.id));
        if (actor.scope === this.id && this.id === own) {
            return (await this.#home(actor))?.packageId === expected;
        }
        // require the published Home in this space
        else if (actor.scope === this.id) {
            return (await this.homeRelease(actor))?.id === expected;
        }
        // require the published Home that the person's own space states
        else {
            return actor.scope === own && caller.credential?.release?.id === expected;
        }
    }

    /** Read the published release that Home runs, absent for a build or another installation. */
    async homeRelease(subject: Subject): Promise<PackageVersion | undefined> {
        // read the image Home runs
        const found = await this.#home(subject);
        if (found === undefined) {
            return undefined;
        }
        const image = await this.running(this.database.snapshot(), found.packageId, found);
        if (image === undefined) {
            return undefined;
        }

        // require a shipped image or the publisher's release, stating none while the registry is away
        const { cache, distribution, scope } = this.machine;
        const isPublished =
            distribution.images.has(image) ||
            (await cache.isPublished(found.packageId, image).catch((error: unknown) => {
                if (!Failure.isTransient(Failure.of(error))) {
                    throw error;
                }
                scope.log.warn("destack.home.release.unavailable", {
                    "destack.space.id": this.id,
                });

                return false;
            }));
        if (!isPublished) {
            return undefined;
        }
        const { root } = await this.builds.image(image);

        return BuildManifest.package(await this.builds.get(root));
    }

    /** Read the installation of this space's Home, absent for another subject. */
    async #home(subject: Subject): Promise<Installation | undefined> {
        const isOwn = subject.scope === this.id && (await this.#isHome(subject));

        return isOwn
            ? await this.database
                  .snapshot()
                  .read(installation.table)
                  .findFirst({ where: { id: installation.identifier(subject.id) } })
            : undefined;
    }

    /** Report whether a subject is the installation of Home in its space. */
    async #isHome(subject: Subject): Promise<boolean> {
        if (!principal.installation.is(subject)) {
            return false;
        }
        const { crypto } = this.machine.environment;
        const scope = { id: subject.scope };

        return (
            subject.id === (await InstallationId.of(scope, accountObject.HOME_INSTALLATION, crypto))
        );
    }

    /** Act as the space or one of its installations, calling out as it, reusing its tokens. */
    identityOf(subject: Subject): Identity {
        // reuse the subject's identity and its tokens
        const key = Subject.key(subject);
        const existing = this.#identities.get(key);
        if (existing !== undefined) {
            return existing;
        }

        // open it with the space's keys toward the universe's issuer
        const opened = this.keystore.identityOf(this.database, subject, {
            issuer: this.universe.issuer,
            send: (request) => this.machine.send(request),
            environment: this.machine.environment,
            release: async () => await this.homeRelease(subject),
        });
        this.#identities.set(key, opened);

        return opened;
    }

    /** Call packages with a credential through the machine's network, toward its universe. */
    session(credential: Credential): Session {
        return new Session(credential, {
            universe: this.universe.origin,
            send: (request) => this.machine.send(request),
            bookmark: new Bookmark(),
            environment: this.machine.environment,
        });
    }

    /** Replicate account rows: the machine's own as the machine, the rest as the space. */
    remote(): ObjectRemote {
        // call the universe as each signer over the machine's socket
        const machine = this.machine.universeConnection(this.universe.origin);
        const signers = new Map<string, ObjectConnection>();
        const connect = (key: string, credential: () => Promise<Credential> | Credential) => {
            // reuse the key's connection
            const connection =
                signers.get(key) ??
                machine.as(async (request) =>
                    (await credential()).authorize(request, accountPackage.id, {}),
                );
            signers.set(key, connection);

            return connection;
        };
        const signed = (signer: Subject = this.principal) =>
            connect(Subject.key(signer), () => this.identityOf(signer).granted);

        // sign as the space or an installation, or act for a person under the needed grant
        const caller = async (signer: Signer, call: sync.Call) => {
            // sign by keys as the space or an installation
            const { subject } = signer;
            if (Subject.same(subject, this.principal) || principal.installation.is(subject)) {
                return signed(subject);
            }

            // act for the person, reusing the connection of the same grant
            const represented = await this.represent(signer, [call]);

            return connect(represented.key, () => represented.credential);
        };

        // follow as a person under their follow grant
        const followed = (person: Subject) =>
            connect(`follow ${Subject.key(person)}`, () => this.follower(person));

        // follow as the machine what is decided for it
        const followerOf = async (subscription: Subscription) => {
            // read whether the follow is decided for the machine
            const { subject } = subscription;
            const isMachine = subject !== undefined && principal.machine.is(subject);

            // follow the space's chain as the machine on a standby
            const isReceiving =
                subscription.name === ObjectSink.chainName(this.id) &&
                (await this.role()) === "standby";

            // follow as the machine, as a person, else as the space
            if (isMachine || isReceiving) {
                return machine;
            } else if (subject !== undefined && principal.user.is(subject)) {
                return followed(subject);
            }

            return signed();
        };

        return {
            // answer as the machine's own connection to the account store does
            connection: machine.connection,
            async *stream(subscription, signal) {
                yield* (await followerOf(subscription)).stream(subscription, signal);
            },
            request: async (subscription) => {
                await (await followerOf(subscription)).request(subscription);
            },
            push: (home, push, signal) => {
                // send the machine's universe writes as the machine, and the space's changes as their signer
                const { mutations, writerId, signer, isQueued } = push;
                const sender = signer === undefined ? machine : signed(signer.subject);

                return sender.push(
                    home,
                    {
                        mutations,
                        chain: [],
                        isQueued,
                        ...(writerId === undefined ? {} : { writerId }),
                    },
                    signal,
                );
            },
            apply: (subscription, pages, signer) =>
                // publish the space's rows as the space, or as their signer
                signed(signer?.subject).apply(subscription, pages),
            call: async (scope, call, signer) =>
                // ask the universe as the machine, and for the space as the query's signer
                (signer === undefined ? machine : await caller(signer, call)).call(scope, call),
            // search the universe as the machine
            search: (request, signal) => machine.search(request, signal),
            broadcast: (scope, object, event, signer) =>
                // send as the machine, or as the event's signer
                (signer === undefined ? machine : signed(signer.subject)).broadcast(
                    scope,
                    object,
                    event,
                ),
            // open the shared socket anew
            reconnect: async () => {
                await machine.reconnect();
            },
            // describe the account store as the machine
            describe: (scope, signal) => machine.describe(scope, signal),
            caller: (scope, signal) => machine.caller(scope, signal),
            declarations: (scope, digest, kind, signal) =>
                machine.declarations(scope, digest, kind, signal),
            types: (scope, types, signal) => machine.types(scope, types, signal),
        };
    }
    /** Open a scope's remote: the start's for the universe and the space's chain, else a home's. */
    remoteOf(start: SpaceStart, scope: string): ObjectRemote {
        // follow the universe, its people and organizations, and the chains of the space and its machine through the start's remote
        const isDirectory =
            accountObject.organization.identifies(scope) || accountObject.user.identifies(scope);
        if (
            isDirectory ||
            [Scope.universe.id, this.principal.id, this.machine.id].includes(scope)
        ) {
            return start.remote;
        }

        // open another scope's remote at its home, once per start
        const known = start.remotes.get(scope);
        if (known !== undefined) {
            return known;
        }
        const remote = start.connections.use(new SpaceRemote(this, start, scope));
        start.remotes.set(scope, remote);

        return remote;
    }

    /** Act for a caller's person or delegate under a grant they consented to, refusing others. */
    onBehalfOf(caller: Caller, requested: ConsentRequest): Credential {
        const subject = this.#subject(caller);
        const space = principal.space.reference(Scope.universe.id, this.id);

        return this.identityOf(space).onBehalfOf(subject, requested);
    }

    /** Act for a person or delegate under the grant the calls need. */
    async represent(
        signer: Signer,
        calls: readonly sync.Call[],
    ): Promise<{ readonly key: string; readonly credential: Credential }> {
        // request the grant the calls need
        const permissions = await Promise.all(calls.map((call) => this.permission(call)));
        const requested = await this.requested(permissions);

        // key the signer and the request
        const { actors, grants } = signer;
        const key = JSON.stringify([Signer.key(signer), requested]);

        // exchange as the last grant's actor, or else as the space
        const acting =
            grants.length === 0
                ? this.principal
                : present(actors[grants.length - 1], "the actor of the last grant");
        const caller = this.#subject(Signer.caller(signer));

        return { key, credential: this.identityOf(acting).onBehalfOf(caller, requested) };
    }

    /** Read the permission a call needs. */
    async permission(call: sync.Call): Promise<PermissionPrompt> {
        // find the call's type among the store's
        const store = await this.#current().store.promise;
        const type = present(store.typeOf(call), `the type of '${call.type.type}.${call.method}'`);
        const target = call.input["id"];
        const objectId = typeof target === "string" ? target : undefined;

        return this.#prompt(type, type.method(call.method).permission, objectId);
    }

    /** Read the credential to follow as a subject. */
    follower(subject: Subject): Credential {
        // follow as a person under their follow grant
        if (principal.user.is(subject)) {
            const space = this.identityOf(this.principal);

            return space.onBehalfOf(this.#subject(Caller.of(subject)));
        }
        // follow as an installation by its keys
        else if (principal.installation.is(subject)) {
            return this.identityOf(subject);
        }
        // follow as the space
        else {
            return this.identityOf(this.principal).granted;
        }
    }

    /** Describe a permission for a person to grant. */
    #prompt(type: ObjectType, name: string, objectId: string | undefined): PermissionPrompt {
        const entry = {
            permission: type.permission(name),
            ...(objectId === undefined ? {} : { objectId }),
        };

        return { entry, within: type.within, access: AccessPresentation.of(entry, () => type) };
    }

    /** Describe the grant the space asks a person for. */
    async requested(permissions: readonly PermissionPrompt[]): Promise<ConsentRequest> {
        // ask as the space for itself, from the person's view of where it lives
        const placed = await accountObject.Space.read(this.database.snapshot(), this.id);
        const owner = await accountObject.Account.of(this.database.snapshot(), placed.scope);

        return {
            type: GRANT_DETAIL,
            delegate: principal.space.reference(Scope.universe.id, this.id),
            package: installationPackage.name,
            packageId: installationPackage.id,
            space: SpaceAddress.of({ space: placed.name, handle: owner.handle }),
            permissions: [...permissions],
        };
    }

    /** Read the live installations a start does not serve, as a failed one may start later. */
    static #pending(
        rows: readonly Installation[],
        started: ReadonlySet<Identifier<"installation">>,
    ): ReadonlyMap<Identifier<"installation">, PackageId> {
        const live = rows.filter(
            (row) =>
                row.deletedAt === null &&
                (row.desired !== null || installation.progress(row) === "waiting"),
        );
        const waiting = live.filter((row) => !started.has(row.id));

        return new Map(waiting.map((row) => [row.id, row.packageId]));
    }

    /** List the installations a start serves, leaving out the refused ones. */
    static #started(
        serving: ReadonlyMap<Identifier<"installation">, InstallationOutcome>,
    ): ReadonlySet<Identifier<"installation">> {
        return new Set(
            [...serving].flatMap(([id, { revisionId }]) => (revisionId === null ? [] : [id])),
        );
    }

    /** Report whether an image is the distribution's, run in the space's own process. */
    #isTrusted(image: Digest): boolean {
        return this.machine.distribution.images.has(image);
    }

    /** Serve each installation main applied: a trusted one in the store, another in its isolate. */
    async #servers(
        installed: readonly InstallationBuild[],
        start: SpaceStart,
        serve?: (
            servers: readonly PackageSource[],
            handlerClients: readonly ObjectHandlerClient[],
            started: ReadonlySet<Identifier<"installation">>,
        ) => void,
    ): Promise<{
        readonly servers: readonly PackageSource[];
        readonly handlerClients: readonly ObjectHandlerClient[];
        readonly serving: ReadonlyMap<Identifier<"installation">, InstallationOutcome>;
    }> {
        // keep this start's runs from before, by installation, revision and image
        const { signal } = start.context;
        const earlier: ReadonlyMap<string, InstallationRun> =
            this.#runs?.start === start ? this.#runs.runs : new Map();
        const keys = installed.map(({ installation: row, revisionId, image }) =>
            Space.#key(row.id, revisionId, image),
        );

        // load the server of each other installation the store runs from its build
        const loaded = await Promise.all(
            installed.map(async ({ installation: row, image }, index) => {
                // take the earlier load, else load a trusted one, reporting a server that fails to load
                const earlierRun = earlier.get(present(keys[index], "the installation's key"));
                const isTrusted = this.#isTrusted(image);
                if (earlierRun !== undefined) {
                    return earlierRun.load;
                } else if (!isTrusted) {
                    return { kind: "client" } as const;
                }
                try {
                    const server = await this.machine.scope.span(
                        "destack.space.serve.import",
                        new InstallationTarget(row, this).attributes,
                        () => this.machine.cache.server(image),
                    );

                    return { kind: "host", server } as const;
                } catch (error) {
                    this.#reportFailed(row, "its server did not load", error);

                    return { kind: "failed", error } as const;
                }
            }),
        );
        const trusted = loaded.flatMap((each) =>
            each.kind === "host" && each.server !== undefined ? [each.server] : [],
        );

        // serve each installation in the store or in its isolate, reusing earlier runs
        const run = async (entry: InstallationBuild, index: number) => {
            // reuse an earlier run and its connections, starting a failed or new one again with its own
            const key = present(keys[index], "the installation's key");
            const load = present(
                loaded[index],
                `the load of installation ${entry.installation.id}`,
            );
            const earlierRun = earlier.get(key);
            const earlierOutcome = earlierRun?.outcome;
            const isReusable =
                earlierOutcome !== undefined &&
                (earlierOutcome.kind !== "failed" || Space.#isUnsupported(earlierOutcome.error));
            const connections =
                isReusable && earlierRun !== undefined
                    ? earlierRun.connections
                    : start.connections.use(new DisposableStack());
            const outcome =
                isReusable && earlierOutcome !== undefined
                    ? earlierOutcome
                    : await this.machine.scope
                          .span(
                              "destack.space.serve.start",
                              new InstallationTarget(entry.installation, this).attributes,
                              () =>
                                  this.#serve(entry, load, {
                                      signal,
                                      trusted,
                                      connections,
                                      context: start.context,
                                  }),
                          )
                          .catch((error: unknown) => {
                              // report an installation that fails to start, and start the space without it
                              this.#reportFailed(
                                  entry.installation,
                                  "its server did not start",
                                  error,
                              );

                              return { kind: "failed", reason: "StartFailed", error } as const;
                          });

            return { entry, key, connections, load, outcome };
        };

        // start the rest before new handler clients, as a new isolate pulls its build through them
        const isNewClient = (index: number): boolean => {
            const outcome = earlier.get(present(keys[index], "the installation's key"))?.outcome;

            return (
                loaded[index]?.kind === "client" &&
                (outcome === undefined ||
                    (outcome.kind === "failed" && !Space.#isUnsupported(outcome.error)))
            );
        };
        const indexes = installed.map((_entry, index) => index);
        const runAt = (index: number) =>
            run(present(installed[index], "the installation's build"), index).then(
                (result) => [index, result] as const,
            );
        const rest = await Promise.all(indexes.filter((index) => !isNewClient(index)).map(runAt));

        // serve the rest with the earlier runs of the failed and new ones, the new ones pending
        const newClients = indexes.filter((index) => isNewClient(index));
        if (newClients.length > 0) {
            const pending = new Set(
                newClients.map(
                    (index) =>
                        present(installed[index], "the installation's build").installation.id,
                ),
            );
            const failed = new Set(
                rest.flatMap(([, { entry, outcome }]) =>
                    outcome.kind === "failed" ? [entry.installation.id] : [],
                ),
            );
            const previous = [...earlier.values()].filter(({ installationId }) =>
                pending.union(failed).has(installationId),
            );
            const current = Space.#collect([...rest.map(([, result]) => result), ...previous]);
            const ids = rest.flatMap(([, { entry, outcome }]) =>
                outcome.kind === "failed" ? [] : [entry.installation.id],
            );
            serve?.(current.servers, current.handlerClients, new Set(ids));
        }

        // start the new handler clients, then order every start as installed
        const started = [...rest, ...(await Promise.all(newClients.map(runAt)))]
            .toSorted(([left], [right]) => left - right)
            .map(([, result]) => result);

        // collect the started servers and handler clients in installation order
        const { servers, handlerClients } = Space.#collect(started);
        const runs = new Map(earlier);
        const serving = new Map<Identifier<"installation">, InstallationOutcome>();
        for (const { entry, key, connections, load, outcome } of started) {
            // close the connections of a failed run started again
            const { id: installationId } = entry.installation;
            const previous = runs.get(key);
            if (previous !== undefined && previous.connections !== connections) {
                previous.connections.dispose();
            }
            runs.set(key, { installationId, connections, load, outcome });

            // serve each installation in its store or its isolate, else record why it failed
            serving.set(
                installationId,
                outcome.kind === "failed"
                    ? {
                          revisionId: null,
                          refusal: {
                              reason: outcome.reason,
                              message: Failure.of(outcome.error).message,
                          },
                      }
                    : { revisionId: entry.revisionId, refusal: null },
            );
        }
        this.#runs = { start, runs };

        return { servers, handlerClients, serving };
    }

    /** Report whether a build needs another platform, so another start fails alike. */
    static #isUnsupported(error: unknown): boolean {
        return Failure.condition(Failure.of(error)) === "UNSUPPORTED";
    }

    /** Split started installations into the store's servers and the handler clients, in order. */
    static #collect(started: readonly { readonly outcome: InstallationRun["outcome"] }[]): {
        readonly servers: readonly PackageSource[];
        readonly handlerClients: readonly ObjectHandlerClient[];
    } {
        return {
            servers: started.flatMap(({ outcome }) =>
                outcome.kind === "server" ? [outcome.server] : [],
            ),
            handlerClients: started.flatMap(({ outcome }) =>
                outcome.kind === "client" ? [outcome.client] : [],
            ),
        };
    }

    /** Build the controller converging a primary space: plan, specify, deploy and serve. */
    reconcile(store: ObjectStore, binder: Binder): Controller<typeof Scope.table> {
        return {
            name: "destack.space.reconcile",
            table: Scope.table,
            when: { scope: this.id },
            reads: InstallationController.watches(this, binder),
            // leave a suspended or non-primary space alone
            reconcile: async (rows, reconciliation) => {
                const isSuspended = rows.some((row) => row.suspendedAt !== null);
                if (!this.isPrimary || isSuspended) {
                    return;
                }
                await this.#reconcile(store, binder, reconciliation);
            },
        };
    }

    /** Report whether this start serves the space as its primary, refusing before it serves. */
    get isPrimary(): boolean {
        return this.#current().role === "primary";
    }

    /** Reconcile the space in one ordered pass, or restart one serving moved partitions. */
    async #reconcile(
        store: ObjectStore,
        binder: Binder,
        reconciliation: Reconciliation,
    ): Promise<void> {
        this.#reconciling += 1;
        try {
            await this.#reconcilePass(store, binder, reconciliation);
        } finally {
            this.#reconciling -= 1;
        }
    }

    /** Run one reconciliation pass for the space. */
    async #reconcilePass(
        store: ObjectStore,
        binder: Binder,
        reconciliation: Reconciliation,
    ): Promise<void> {
        // read the account from the space's row once
        const start = this.#current();
        const [row] = await this.database
            .select({ account: accountObject.space.table.scope })
            .from(accountObject.space.table)
            .where(eq(accountObject.space.table.id, this.id));
        const partitions = row === undefined ? start.partitions : this.partitions(row.account);

        // request the reload without awaiting it: reload awaits this start's controllers stopping, this one among them
        if (canonicalize(partitions) !== canonicalize(start.partitions)) {
            this.#restart(start, "its partitions moved").catch(reportError);

            return;
        }

        // read the copy of the placement that wakes this controller
        const placed = await this.database
            .snapshot()
            .read(accountObject.placement.table)
            .findFirst({ where: { space: { id: this.id } } });

        // leave the other installations to the next pass until the space serves
        const isStarting = placed?.status !== "serving";
        const isIncluded = (each: Installation) => !isStarting || Space.#isFirst(each);

        // reconcile plan, specify, provision, deploy and serve until the served set stops moving
        let transientError: Error | undefined;
        for (let round = 0; round < 4; round += 1) {
            // plan and resolve all installations to fixed point before specifying resources
            let state = await InstallationController.readState(store, this.id);
            for (let pass = 0; pass < 16; pass += 1) {
                const planned = await InstallationController.plan(
                    this,
                    store,
                    binder,
                    reconciliation,
                    isIncluded,
                    state,
                );
                state = planned.state;
                transientError ??= planned.error;
                const resolved = await InstallationController.resolveSpace(
                    this,
                    store,
                    reconciliation,
                    state,
                );
                if (!resolved && !planned.isChanged) {
                    break;
                }
                if (resolved) {
                    state = await InstallationController.readState(store, this.id);
                }
            }

            // specify every changed resource in one batch once the space is here, then provision them
            if (row !== undefined) {
                await binder.specify(store, this.id, {
                    installed: state.rows,
                    revisions: state.revisions,
                });
                await store.provision(this.id, reconciliation);
            }

            // deploy every ready installation before updating the object store
            const deployed = await InstallationController.deploy(
                this,
                store,
                binder,
                reconciliation,
                isIncluded,
                state,
            );
            transientError ??= deployed.error;

            // apply the converged installations to the object store once when the served set moved
            const mainKey = await Space.#mainKey(this.database.snapshot(), deployed.main);
            const serveKey = Space.#serveKeyOf(deployed.rows, mainKey);
            const isServedMoved =
                this.#servedState?.start !== start || this.#servedState.key !== serveKey;
            if (!isServedMoved) {
                break;
            }
            // serve again on the next pass after a failed start
            const own = this.#own;
            const startFailure = await this.#applyServed(reconciliation.signal);
            transientError ??= startFailure;
            this.#servedState =
                startFailure === undefined
                    ? { start, key: await this.#serveStateKey() }
                    : undefined;

            // specify and provision any resources declared during deploy, skipping provision when nothing changed
            if (row !== undefined) {
                const isSpecified = await binder.specify(store, this.id, {
                    installed: deployed.rows,
                    revisions: state.revisions,
                });
                if (isSpecified) {
                    await store.provision(this.id, reconciliation);
                }
            }
            if (this.#own !== own) {
                break;
            }
            const hasUnconverged = deployed.rows.some(
                (each) =>
                    isIncluded(each) &&
                    each.deletedAt === null &&
                    (each.desired === null || each.current?.id !== each.desired.id),
            );
            if (!hasUnconverged) {
                break;
            }
        }

        // tell the universe once the Home of a primary is decided
        if (start.role === "primary") {
            await this.#reportServing();
        }

        // rethrow any transient failure after healthy installations converged so the loop retries
        if (transientError !== undefined) {
            throw transientError;
        }
    }

    /** Report whether a new space serves an installation before the others. */
    static #isFirst(row: Installation): boolean {
        return (
            row.name === HOME_INSTALLATION ||
            row.kind === "automatic" ||
            row.source.kind === "distribution"
        );
    }

    /** Build a compact key of this space's installations to skip redundant store serves. */
    async #serveStateKey(): Promise<string> {
        // read this space's installations and main database applied states
        const snapshot = this.database.snapshot();
        const rows = await snapshot
            .read(installation.table)
            .findMany({ where: { scope: this.id } });
        const main = await Database.mainMaybe(snapshot, this.id);

        return Space.#serveKeyOf(rows, await Space.#mainKey(snapshot, main));
    }

    /** Key the main database by the states it applied. */
    static async #mainKey(
        snapshot: Pick<Snapshot, "read">,
        main: Database | undefined,
    ): Promise<string> {
        // read the applied states, none without a main database
        if (main === undefined) {
            return "";
        }
        const states = await Database.states(snapshot, main);

        return `${main.id}:${ResourceState.applied(states).join(",")}`;
    }

    /** Key the installations and the main database. */
    static #serveKeyOf(rows: readonly Installation[], mainKey: string): string {
        return [
            mainKey,
            ...rows
                .map(
                    (row) =>
                        `${row.id}:${row.desired?.id ?? ""}:${row.current?.id ?? ""}:${row.deletedAt ?? ""}:${Installation.isBound(row)}`,
                )
                .toSorted(),
        ].join("|");
    }

    /** Serve an installed set in this start, recording what it serves, answering the rows left. */
    async #serveInstallations(
        {
            installed,
            rows,
            failed,
        }: {
            readonly installed: readonly InstallationBuild[];
            readonly rows: readonly Installation[];
            readonly failed: ReadonlyMap<Identifier<"installation">, unknown>;
        },
        signal: AbortSignal,
    ): Promise<readonly Installation[]> {
        // wait for the store, as installations read settings along its chain
        const start = this.#current();
        const store = await start.store.promise;
        await store.ready(signal);
        const { scope } = this.machine;

        // take the refusals of an unchanged set, serving the builds from before in their place
        const keys = Space.#keys(installed);
        const isUnchanged = start.refused?.keys.symmetricDifference(keys).size === 0;
        const refusals = new Map(isUnchanged ? start.refused?.refusals : []);
        let served = installed.map((each) =>
            refusals.has(each.installation.id) ? (each.previous ?? each) : each,
        );

        // serve the set, again with the build from before in place of each refused one
        let applied: ReadonlySet<string> | undefined = this.#serving(start.installed);
        let outcomes: Map<Identifier<"installation">, InstallationOutcome>;
        let refused: readonly InstallationBuild[];
        do {
            // start the builds, the other installations' types waiting while new isolates start
            const builds = served;
            let isInterim = false;
            const { servers, handlerClients, serving } = await scope.span(
                "destack.space.serve.load",
                {},
                () =>
                    this.#servers(builds, start, (first, firstIsolates, started) => {
                        store.setPending(Space.#pending(rows, started));
                        start.context.serve(store.apply(this.#storeServers(first), firstIsolates));
                        isInterim = true;
                    }),
            );
            outcomes = new Map(serving);
            applied = isInterim ? undefined : applied;

            // hand a changed set to the store once no build is left to replace
            refused = Space.#replaceable(served, outcomes);
            if (refused.length === 0) {
                // wait for the live installations that do not start
                store.setPending(Space.#pending(rows, Space.#started(outcomes)));

                // serve the others
                const started = this.#serving(served);
                if (applied === undefined || applied.symmetricDifference(started).size > 0) {
                    await scope.span("destack.space.serve.apply", {}, async () => {
                        start.context.serve(
                            store.apply(this.#storeServers(servers), handlerClients),
                        );
                    });
                }
                applied = started;

                // note the ones the store leaves out
                const left = [
                    ...store.refused.map((each) => ({ ...each, reason: "Refused" as const })),
                    ...store.waiting.map((each) => ({
                        ...each,
                        reason: "WaitingForTypes" as const,
                    })),
                ];
                for (const { installation: id, reason, error } of left) {
                    const refusal = { reason, message: error.message };
                    outcomes.set(id, { revisionId: null, refusal });
                }
                refused = Space.#replaceable(served, outcomes);
            }

            // take the build from before in place of each refused one
            for (const { installation: row } of refused) {
                refusals.set(row.id, outcomes.get(row.id)?.refusal ?? null);
            }
            const replaced = new Set(refused);
            served = served.map((each) => (replaced.has(each) ? (each.previous ?? each) : each));
        } while (refused.length > 0);

        // note why each replaced build is refused, remembering it once every build started
        for (const [id, refusal] of refusals) {
            outcomes.set(id, { revisionId: outcomes.get(id)?.revisionId ?? null, refusal });
        }
        const isStarted = [...outcomes.values()].every((each) => Space.#hasStarted(each));
        start.refused = isStarted ? { keys, refusals } : undefined;

        // follow the distribution's image of each installation following the distribution, rolling out a changed one
        const followed = await scope.span("destack.space.serve.follow", {}, () =>
            Installation.follow(
                store,
                this.id,
                rows,
                (packageId) => this.machine.distribution.release(packageId)?.image,
                signal,
            ),
        );

        // fail an installation whose bound build refused to open or whose tables stayed
        for (const [id, error] of failed) {
            const row = present(
                rows.find((each) => each.id === id),
                `the installation ${id}`,
            );
            const revisionId = outcomes.get(id)?.revisionId ?? null;
            const isServed = revisionId !== null && revisionId === row.desired?.id;
            if (revisionId === null || (Installation.isBound(row) && !isServed)) {
                const isRefused = this.#refused.has(id);
                this.#reportFailed(
                    row,
                    isRefused ? "its release cannot change its tables" : "its build did not open",
                    error,
                );
                const reason = isRefused ? "MigrationFailed" : "LoadFailed";
                const { message } = Failure.of(error);
                outcomes.set(id, { revisionId, refusal: { reason, message } });
            }
        }

        // forget the last failure of each installation that starts
        for (const [id, outcome] of outcomes) {
            if (Space.#hasStarted(outcome)) {
                this.#failed.delete(id);
            }
        }

        // record what the start serves of each installation
        const errors = Installation.refusals(followed, outcomes);
        const recorded = await scope.span("destack.space.serve.record", {}, () =>
            Installation.serve(store, this.id, followed, outcomes, signal),
        );

        // report each refusal of the store it recorded, a failed load or start being reported where it failed
        const telemetry = TelemetryScope.of(
            import.meta.destack.package,
            this.machine.environment.telemetry,
        );
        for (const [id, refusal] of errors) {
            if (outcomes.get(id)?.refusal?.reason === "Refused") {
                telemetry.captureException(refusal, { isEscaped: true });
            }
        }

        // record the set the start serves, and close the other runs
        start.installed = served;
        const kept = Space.#keys(served);
        const runs = new Map(this.#runs?.runs);
        for (const [key, run] of runs) {
            if (!kept.has(key)) {
                run.connections.dispose();
                runs.delete(key);
            }
        }
        this.#runs = { start, runs };

        return recorded;
    }

    /** List the refused builds that have one served before. */
    static #replaceable(
        installed: readonly InstallationBuild[],
        outcomes: ReadonlyMap<Identifier<"installation">, InstallationOutcome>,
    ): readonly InstallationBuild[] {
        return installed.filter(
            ({ installation: row, previous }) =>
                previous !== undefined && outcomes.get(row.id)?.revisionId === null,
        );
    }

    /** Report whether a build started, served or refused by the store. */
    static #hasStarted({ refusal }: InstallationOutcome): boolean {
        return (
            refusal?.reason !== "LoadFailed" &&
            refusal?.reason !== "MigrationFailed" &&
            refusal?.reason !== "StartFailed"
        );
    }

    /** List the keys of an installed set's runs that started. */
    #serving(installed: readonly InstallationBuild[]): Set<string> {
        const runs = this.#runs?.runs ?? new Map<string, InstallationRun>();

        return new Set(
            [...Space.#keys(installed)].filter((key) => {
                const kind = runs.get(key)?.outcome.kind;

                return kind !== undefined && kind !== "failed";
            }),
        );
    }

    /** Read the space's installations, their builds, and the builds that refused to open. */
    async installations(
        open: (packageId: PackageId, image: Digest) => Promise<BuildReader | undefined>,
    ): Promise<{
        readonly rows: readonly Installation[];
        readonly installed: InstallationBuild[];
        readonly failed: ReadonlyMap<Identifier<"installation">, unknown>;
    }> {
        // read no installations of a space before its instantiation gives it main
        const snapshot = this.database.snapshot();
        const spaceId = this.id;
        const main = await Database.mainMaybe(snapshot, spaceId);
        if (main === undefined) {
            return { rows: [], installed: [], failed: new Map() };
        }

        // read the installations, and their revisions with their bindings and builds
        const installations = await Installation.read(snapshot, spaceId);
        const revisionIds = installations.flatMap((entry) =>
            [entry.desired, entry.current].flatMap((each) => (each === null ? [] : [each.id])),
        );
        const revisions = await snapshot
            .read(installationRevision.table)
            .findMany({ where: { scope: spaceId, id: { in: revisionIds } } });
        const builds = await snapshot.read(build.table).findMany({
            where: { scope: spaceId, id: { in: revisions.map((entry) => entry.build.id) } },
        });

        // read each revision's build and its declarations once, noting refusals
        const failed = new Map(this.#refused);
        const declared = new Map(
            await Promise.all(
                revisions.map(async (revision) => {
                    // open the revision's build by its installation's package and its image
                    const built = present(
                        builds.find((each) => each.id === revision.build.id),
                        `the build of revision ${revision.id}`,
                    );
                    const installed = present(
                        installations.find(
                            (entry) =>
                                entry.desired?.id === revision.id ||
                                entry.current?.id === revision.id,
                        ),
                        `the installation of revision ${revision.id}`,
                    );
                    // read its declarations without its object types, failing this installation alone
                    try {
                        const target = new InstallationTarget(installed, this);
                        const image = target.image(Build.image(built));
                        if (image === undefined || failed.has(installed.id)) {
                            return [];
                        }

                        // keep the declarations of a build the start has
                        const kept = this.#start?.installed.find(
                            (each) => each.revisionId === revision.id && each.image === image,
                        );
                        if (kept !== undefined) {
                            const { declarations } = kept;

                            return [[revision.id, { image, declarations }] as const];
                        }

                        // open it otherwise
                        const reader = await open(installed.packageId, image);
                        if (reader === undefined) {
                            return [];
                        }
                        const declarations = (await reader.declarations()).filter(
                            (each) => !OBJECT_KIND.has(each),
                        );

                        return [[revision.id, { image, declarations }] as const];
                    } catch (error) {
                        if (Failure.condition(Failure.of(error)) === "CANCELLED") {
                            throw error;
                        }

                        failed.set(installed.id, error);

                        return [];
                    }
                }),
            ).then((entries) => entries.flat()),
        );

        // serve each installation at its revision once it is bound, its resources holding its states, else at the revision it deployed last
        const served = await Promise.all(
            installations.map(async (entry) => {
                // serve a bound revision whose build is open
                const isBound =
                    entry.desired !== null &&
                    declared.has(entry.desired.id) &&
                    Installation.isBound(entry);
                const revision = isBound ? entry.desired : entry.current;

                return revision === null ? [] : [{ installation: entry, revisionId: revision.id }];
            }),
        );

        // select each one whose revision binds its own resources, since servers open them at start and read secrets on use
        const buildOf = (
            entry: Installation,
            revisionId: Identifier<"installation-revision">,
            previous: InstallationBuild | undefined,
        ): InstallationBuild | undefined => {
            // read the served revision's build and declarations, leaving out one whose build is absent
            const opened = declared.get(revisionId);
            if (opened === undefined) {
                return undefined;
            }
            const { image, declarations } = opened;

            // serve one once it binds every resource it provisions
            const revision = revisions.find((each) => each.id === revisionId);
            const { packageId } = entry;
            const hasBindings = declarations
                .filter((each) => each.provisioned === true)
                .every(
                    (each) =>
                        revision !== undefined &&
                        revision.bindings.some(
                            (bound) => bound.packageId === packageId && bound.name === each.name,
                        ),
                );

            return hasBindings
                ? { installation: entry, revisionId, image, declarations, previous }
                : undefined;
        };
        const installed = served.flat().flatMap(({ installation: entry, revisionId }) => {
            // keep the build served before beside a new one
            const { current } = entry;
            const previous =
                current === null || current.id === revisionId
                    ? undefined
                    : buildOf(entry, current.id, undefined);
            const built = buildOf(entry, revisionId, previous);

            return built === undefined ? [] : [built];
        });

        return { rows: installations, installed, failed };
    }

    /** Key the runs of an installed set. */
    static #keys(installed: readonly InstallationBuild[]): ReadonlySet<string> {
        return new Set(
            installed.map(({ installation: row, revisionId, image }) =>
                Space.#key(row.id, revisionId, image),
            ),
        );
    }

    /** Key an installation's server by its installation, revision and image. */
    static #key(
        installationId: Identifier<"installation">,
        revisionId: Identifier<"installation-revision">,
        image: Digest,
    ): string {
        return `${installationId}@${revisionId}@${image}`;
    }

    /** Serve one installation: a loaded server in the store, else its handlers in an isolate. */
    async #serve(
        { installation: row, revisionId, image, declarations }: InstallationBuild,
        load: InstallationRun["load"],
        run: {
            readonly signal: AbortSignal;
            readonly trusted: readonly PackageServer[];
            readonly connections: DisposableStack;
            readonly context: WorkloadContext;
        },
    ): Promise<InstallationRun["outcome"]> {
        // serve a loaded server in the store, activated once its revision and any grant it needs exist
        const { signal, trusted, connections } = run;
        const stored = load.kind === "host" ? load.server : undefined;
        if (load.kind === "failed") {
            return { kind: "failed", reason: "LoadFailed", error: load.error };
        }
        const revision = await this.database
            .snapshot()
            .read(installationRevision.table)
            .findFirst({ where: { id: revisionId } });
        const { bindings } = present(revision, `revision ${revisionId}`);
        if (stored !== undefined) {
            const caller = this.#callerOnce(row, stored.package, bindings);
            const resources = await this.machine.scope.span(
                "destack.space.serve.resources",
                {},
                () => this.#resources(row, stored.package, caller, trusted, bindings),
            );
            const context = await this.machine.scope.span("destack.space.serve.context", {}, () =>
                this.#context(row, image, declarations, resources, caller, connections),
            );
            const requested = PackageDescription.grants(stored.package, "install").space ?? {};
            const isGrantRequired = Object.entries(requested).some(
                ([scope, each]) => scope !== "space" && each.length > 0,
            );
            const activation = (stopped: AbortSignal) =>
                this.#activate(
                    row,
                    revisionId,
                    isGrantRequired,
                    AbortSignal.any([signal, stopped]),
                );

            // start its views in the store's process on first render, on the store's memory databases
            const views = this.#startViews(image, context, run.context);

            const server = { ...context, activation };

            return {
                kind: "server",
                server: { kind: "installation", implementation: stored, server },
                views,
            };
        }
        // read another package's bundles for the machine's targets, then run its handlers in its isolate
        else {
            await Promise.all(
                BuildBundle.runtimes(packageRuntime.RUNTIMES).map((runtime) =>
                    this.machine.cache.store.bundle(image, runtime),
                ),
            );
            const caller = this.#callerOnce(row, { resources: {} }, bindings);
            const context = await this.#context(
                row,
                image,
                declarations,
                new ResourceContext(),
                caller,
                connections,
            );

            // start a trusted package's views in the store's process on first render, as a server's
            const views =
                load.kind === "host" ? this.#startViews(image, context, run.context) : undefined;

            // read its object types too, which the store serves by its handlers
            const reader = await this.root(row.packageId, image);

            return {
                kind: "client",
                client: this.#handlerClient(row, context, await reader.declarations()),
                views,
            };
        }
    }

    /** Build a lazy starter for an image's in-process views, started on first render. */
    #startViews(
        image: Digest,
        server: ServerContext,
        context: WorkloadContext,
    ): () => Promise<WorkloadImplementation["view"]> {
        let started: Promise<WorkloadImplementation["view"]> | undefined;

        return () => {
            // start the view workload once, forgetting a failed start so the next render retries
            if (started === undefined) {
                started = this.machine.scope.span("destack.space.serve.views", {}, async () => {
                    // read the image's view workload
                    const workload = await this.machine.cache.views(image);

                    return workload === undefined
                        ? undefined
                        : (await workload.start({ ...context, server })).view;
                });
                started.catch(() => {
                    started = undefined;
                });
            }

            return started;
        };
    }

    /** Activate an installation once it applied its revision and has any grant it needs. */
    async #activate(
        target: Installation,
        revisionId: Identifier<"installation-revision">,
        isGrantRequired: boolean,
        signal: AbortSignal,
    ): Promise<void> {
        // wait for both, leaving the wait once the start stops
        await this.#applied(target, revisionId, isGrantRequired, signal).catch((error: unknown) => {
            if (!signal.aborted) {
                throw error;
            }
        });
    }

    /** Wait until an installation applied a revision and any grant it needs arrived. */
    async #applied(
        target: Installation,
        revisionId: Identifier<"installation-revision">,
        isGrantRequired: boolean,
        signal: AbortSignal,
    ): Promise<void> {
        // wait for the revision, applied or served before, and for the replica of its space's grant
        const parties = {
            delegator: principal.space.reference(Scope.universe.id, target.scope),
            delegate: principal.installation.reference(target.scope, target.id),
        };
        const tables = isGrantRequired ? [installation.table, accessGrant] : [installation.table];
        await this.database.log.waitUntil(
            async () => {
                // read the installation's applied revision and the grant it needs
                const snapshot = this.database.snapshot();
                const [row] = await snapshot
                    .read(installation.table)
                    .findMany({ where: { id: target.id } });
                const isApplied =
                    row !== undefined &&
                    [Installation.revision(row)?.id, row.current?.id].includes(revisionId);
                const isGranted =
                    !isGrantRequired ||
                    (await Grant.find(snapshot, parties, this.machine.environment.clock.now())) !==
                        undefined;

                return isApplied && isGranted;
            },
            signal,
            { tables },
        );
    }

    /** Bind a package's declared resources and secrets to the host's clients for it. */
    async #resources(
        row: Installation,
        handle: Pick<Package, "resources" | "secrets">,
        caller: () => Promise<EgressCaller>,
        trusted: readonly PackageServer[],
        bindings: readonly Binding[],
    ): Promise<ResourceContext> {
        const bound = new ResourceContext();
        for (const declaration of [
            ...Object.values(handle.secrets),
            ...Object.values(handle.resources),
        ]) {
            // refuse a requirement another package declares
            if (!ResourceDeclaration.is(declaration)) {
                throw new TypeError(
                    `installation '${row.id}' binds '${declaration.name}', which is no declaration of this process's resource kinds`,
                );
            }
            bound.bind(declaration, await this.#open(row, declaration, caller, trusted, bindings));
        }

        return bound;
    }

    /** Open a declaration an installation binds in this process, through what opens its kind. */
    async #open(
        row: Installation,
        declaration: ResourceDeclaration<unknown>,
        caller: () => Promise<EgressCaller>,
        trusted: readonly PackageServer[],
        bindings: readonly Binding[],
    ): Promise<unknown> {
        // take the target the served revision binds the declaration to
        const { scope } = row;
        const { packageId } = row;
        const found = present(
            bindings.find((each) => each.packageId === packageId && each.name === declaration.name),
            `the binding of ${declaration.name} by ${row.id}`,
        );
        const { target } = found;
        const bindable = ObjectBindingKind.of(trusted).find((each) =>
            each.kind.is(declaration.kind.name, declaration.kind.packageId),
        );
        const provider = [...this.providers, ...StoreProvider.of(trusted)].find((each) =>
            each.kind.is(declaration.kind.name, declaration.kind.packageId),
        );

        // connect to a bound object, such as a secret, or a store resource, such as a vault, through the store
        if (bindable !== undefined) {
            return bindable.connect(this.#current().store.promise, row, found);
        } else if (provider !== undefined && "connect" in provider) {
            return provider.connect(this.#current().store.promise, row, found);
        }
        // call a bound installation through the machine's egress, as an instance's binding does
        else if (InstallationBinding.is(declaration)) {
            return this.#client(declaration, found, caller);
        }
        // call an external resource, such as a connection's API, through the egress below its identifier
        else if (declaration.connectors[EGRESS_PROVIDER] !== undefined) {
            const url = Egress.url(EGRESS_ORIGIN, found.target);
            const send = async (request: Request) => this.#egress(await caller(), request);
            const client: ExternalClient & AsyncDisposable = {
                url,
                fetch: (path, init = {}) => send(new Request(`${url}${path}`, init)),
                [Symbol.asyncDispose]: () => Promise.resolve(),
            };

            return client;
        }
        // open a bucket from the space's buckets
        else if (declaration.kind.is(BucketKind.name, BucketKind.packageId)) {
            return this.#current().buckets.open({ bucketId: bucket.identifier(target) }, scope);
        }
        // connect another resource where its provider placed it, through the connector of that provider
        else if (provider !== undefined) {
            return this.#connect(row, declaration, provider, target, this.connectors);
        }
        // refuse a kind nothing here opens
        else {
            throw InstallationError.of(
                "RESOURCE_UNSUPPORTED",
                `in-process '${declaration.kind.name}' on this machine is not supported`,
            );
        }
    }

    /** Open a bound installation's client, calling through the machine's egress. */
    async #client(
        declaration: InstallationBinding,
        bound: Pick<Binding, "target" | "targetSpaceId">,
        caller: () => Promise<EgressCaller>,
    ): Promise<unknown> {
        // send each call as the installation's in-store caller
        const send = async (request: Request) => this.#egress(await caller(), request);

        // call a bound installation's procedures below its address
        const mounted = PackageMount.path(declaration.handle.id);
        const url =
            bound.targetSpaceId === null
                ? Egress.url(EGRESS_ORIGIN, await this.#reference(bound))
                : `${Egress.url(EGRESS_ORIGIN, Egress.address(bound.target, bound.targetSpaceId))}${mounted}`;
        const client = createClient<ProcedureRouter, { readonly authentication?: Authentication }>(
            declaration.handle,
            {
                url,
                fetch: send,
                headers: (options) =>
                    Exchange.write(
                        Exchange.of(
                            options.context?.authentication?.caller,
                            options.context?.authentication?.credential,
                        ),
                    ),
            },
            this.machine.environment,
        );

        return Object.assign(client, { [Symbol.asyncDispose]: () => Promise.resolve() });
    }

    /** Read the reference a local binding targets: a dependency's address. */
    async #reference(bound: Pick<Binding, "target" | "targetSpaceId">): Promise<string> {
        // take another space's installation by its name there
        if (bound.targetSpaceId !== null) {
            return bound.target;
        }

        // read the reference of the dependency the binding targets
        const view = this.database.snapshot();
        const { target } = bound;
        const found = await view
            .read(dependency.table)
            .findFirst({ where: { id: dependency.identifier(target) } });

        return ResourceRecord.reference(present(found, `the resource ${target}`));
    }

    /** Build an installation's in-store caller once per start, at its first call. */
    #callerOnce(
        row: Installation,
        handle: Pick<Package, "resources">,
        bindings: readonly Binding[],
    ): () => Promise<EgressCaller> {
        let built: Promise<EgressCaller> | undefined;

        return () => (built ??= this.#caller(row, handle, bindings));
    }

    /** Read an in-process installation as its egress's caller, with what it binds. */
    async #caller(
        row: Installation,
        handle: Pick<Package, "resources">,
        bindings: readonly Binding[],
    ): Promise<EgressCaller> {
        // take the served revision's bindings to targets here, and the resources they target
        const local = bindings.filter((each) => each.targetSpaceId === null);
        const provided = this.providers.filter(
            (each): each is SpaceProvider => !("connect" in each),
        );
        const resources = await Promise.all(
            provided.map(async (provider) => {
                // read the provider's resources the bindings target, as a deployment captures them
                const { object } = provider;
                const targets = local.filter((each) => object.identifies(each.target));
                const rows =
                    targets.length === 0
                        ? []
                        : await this.database
                              .select()
                              .from(object.table)
                              .where(object.withIds(targets.map((each) => each.target)));

                return rows.flatMap((found): WorkloadResource[] => {
                    const entry = present(
                        local.find((each) => each.target === found.id),
                        `the binding of ${found.id}`,
                    );

                    // refuse a target bound before its provider placed it, which activation rules out
                    if (found.reference === null || found.provider === null) {
                        throw InstallationError.of(
                            "RESOURCE_NOT_FOUND",
                            `resource '${found.id}' that '${entry.name}' of '${row.name}' binds not found`,
                        );
                    }

                    return [
                        {
                            id: ResourceId.parse(found.id),
                            scope: found.scope,
                            spec: found.spec,
                            reference: found.reference,
                            packageId: entry.packageId,
                            name: entry.name,
                            kind: provider.kind.name,
                            provider: found.provider,
                        },
                    ];
                });
            }),
        );

        // take the installations of other spaces it binds, by the package each declaration calls
        const installations = bindings.flatMap((each): WorkloadInstallation[] => {
            const declared = Object.values(handle.resources).find(
                (declaration) => declaration.name === each.name,
            );

            return each.targetSpaceId === null || !InstallationBinding.is(declared)
                ? []
                : [
                      {
                          packageId: each.packageId,
                          name: each.name,
                          package: declared.handle.id,
                          installation: each.target,
                          scope: each.targetSpaceId,
                      },
                  ];
        });

        return {
            scope: Installation.space(row),
            installationId: row.id,
            resources: resources.flat(),
            installations,
            runs: {
                kind: "store",
                revisionId: present(row.desired, `the revision of ${row.name}`).id,
            },
        };
    }

    /** Connect a resource where its provider placed it, through the machine's connector for it. */
    async #connect(
        row: Installation,
        declaration: ResourceDeclaration<unknown>,
        provider: SpaceProvider,
        target: string,
        connectors: readonly Connector[],
    ): Promise<unknown> {
        // read the resource's row
        const resource = provider.object.identifier(target);
        const found = present(
            await this.database
                .snapshot()
                .read(provider.object.table)
                .findFirst({ where: { id: resource } }),
            `the resource ${resource}`,
        );
        const code = present(found.provider, `the provider of ${resource}`);

        // refuse a resource no connector here connects to
        const connector = connectors.find((each) => each.code === code);
        if (connector === undefined) {
            throw InstallationError.of(
                "PROVIDER_BLOCKED",
                `cannot open resource '${resource}': this machine does not connect to its provider '${code}'`,
            );
        }

        return connector.connect(
            {
                resource: ResourceId.parse(resource),
                kind: declaration.kind.name,
                provider: code,
                reference: present(found.reference, `the reference of ${resource}`),
            },
            declaration,
            this.machine.environment,
        );
    }

    /** Describe an installation to its code serving in the store, calling the platform as it. */
    async #context(
        row: Installation,
        image: Digest,
        declarations: readonly graph.Declaration[],
        resources: ResourceContext,
        caller: () => Promise<EgressCaller>,
        connections: DisposableStack,
    ): Promise<ServerContext> {
        // connect to the space's stack store in process as the installation, through the machine's sockets
        const { machine } = this;
        const host = machine.sockets;
        const { id } = row;
        const scope = Installation.space(row);
        const signer = principal.installation.reference(scope, id);
        const stack = ObjectConnection.open({
            scope,
            url: ObjectConnection.url(STACK_ORIGIN),
            network: host.network((request) =>
                this.call(installationPackage.id, request, async () =>
                    this.identityOf(signer).authentication(installationPackage.id, scope),
                ),
            ),
            environment: machine.environment,
        });
        connections.defer(() => stack.close("the space stopped"));
        const at = (address: string) => ({
            url: Egress.url(EGRESS_ORIGIN, address),
            fetch: async (request: Request) => this.#egress(await caller(), request),
            authorize: async (request: Request) =>
                (await this.gateway()).authorize(await caller(), request),
        });
        const peers = new Map<string, ObjectConnection>();

        // describe its build and package, settings, keys rooted in its space's identity, replicas and peers
        const reader = await this.root(row.packageId, image);
        const description = PackageDescription.find(declarations);
        const identity = present(
            await machine.scope.span("destack.space.serve.context.keys", {}, () =>
                this.keystore.deriver(this.database, scope),
            ),
            `the keys of ${scope}, which this machine keeps`,
        );

        // serve below the installation's mount at this machine's origin, on the network its sandbox lists
        const named = row;
        const network = new SpaceNetwork(
            this.machine.environment.network,
            this.machine.isPublicOnly,
        ).for(named.name, PackageDescription.sandbox(description));
        const { clock, scheduler, random, crypto, compression, telemetry, locale, timeZone } =
            machine.environment;

        return {
            installation: id,
            name: named.name,
            scope,
            url: InstallationMount.url(machine.origin, scope, id),
            universe: (await machine.universe()).origin,
            build: reader,
            resources,
            keys: InstallationRoot.lazy(identity, id, machine.environment.crypto),
            fetch: (request) => network.fetch(request),
            environment: {
                clock,
                scheduler,
                random,
                crypto,
                network,
                compression,
                telemetry,
                locale,
                timeZone,
                build: image,
            },
            dependencies: async () => await this.dependencies(row.packageId, image),
            distribution: this.machine.distribution,
            run: async (...given) => await this.runExport(...given),
            layer: this.machine.builds.layer,
            settings: await machine.scope.span("destack.space.serve.context.settings", {}, () =>
                this.settings(this.database, declarations, id),
            ),
            remote: stack,
            connect: (address, packageId) => {
                // connect to the package's store at the address through egress, once per package and address
                const key = `${address} ${packageId}`;
                const known = peers.get(key);
                if (known !== undefined) {
                    return known;
                }
                const connection = ObjectConnection.open({
                    scope: address,
                    url: ObjectConnection.url(`${at(address).url}${PackageMount.path(packageId)}`),
                    authorize: at(address).authorize,
                    network: host.network(at(address).fetch),
                    environment: machine.environment,
                });
                peers.set(key, connection);
                connections.defer(() => connection.close("the space stopped"));

                return connection;
            },
            at,
        };
    }

    /** List the partitions the space serves in an account: itself, and the account at its home. */
    partitions(account: string | undefined): readonly string[] {
        return account !== undefined && accountObject.Account.home(account) === this.id
            ? [this.id, account]
            : [this.id];
    }

    /** Require a token bound to one of the partitions the space serves. */
    requirePartition(verified: Authentication): void {
        // refuse a token bound to none
        const { scope } = verified.credential;
        if (scope === undefined) {
            throw InstallationError.of(
                "PARTITION_TOKEN_DENIED",
                "partition is forbidden: the universe token is bound to none",
            );
        }
        // refuse one bound to another
        else if (!this.#current().partitions.includes(scope)) {
            throw InstallationError.of(
                "PARTITION_TOKEN_DENIED",
                "partition is forbidden: the universe token is bound to another partition",
            );
        }
    }

    /** Place another space's verified caller inside its account's chain, as this space records. */
    async contain(verified: Authentication): Promise<Authentication> {
        // find the account the universe places the signing space in: the acting space or its installation's
        const { caller } = verified;
        const acting = Caller.principal(caller);
        const signer = principal.installation.is(acting) ? acting.scope : acting.id;
        const space = schema.identifier("space").parse(signer);
        const [placement] = await accountObject.Placement.find(this.machine.directory.snapshot, [
            space,
        ]);
        if (placement === undefined) {
            throw InstallationError.of("PLACEMENT_NOT_FOUND", `placement of '${space}' not found`);
        }

        // add the account's stored chain
        // NOTE #Incomplete: skips a foreign account, as its container is unknown here
        const chains = await Scope.chains(this.database.snapshot(), [placement.scope]);
        const links = chains.get(placement.scope) ?? [];
        const inside = links.flatMap((link) =>
            link.object.id === Scope.universe.id ? [] : [{ ...link.object, relation: CONTAINED }],
        );

        return { ...verified, caller: { ...caller, groups: [...caller.groups, ...inside] } };
    }

    /** The space's running workload. */
    get instance(): WorkloadInstance {
        return present(this.#instance, "the space's workload");
    }

    /** The host of the space's buckets, which the workload's current start opened. */
    get buckets(): CatalogueBucketHost {
        return this.#current().buckets;
    }

    /** Run work of the space, keeping the space from eviction until it settles. */
    async run<Value>(work: () => Promise<Value>): Promise<Value> {
        this.#inFlight += 1;
        try {
            return await work();
        } finally {
            this.#inFlight -= 1;
        }
    }

    /** Hand a request to one of the space's packages as a verified caller. */
    async call(packageId: PackageId, request: Request, voucher?: Voucher): Promise<Response> {
        return await this.run(async () => {
            // find the package, then hand it the request
            await this.start();
            const served = this.instance.packages.find((handle) => handle.id === packageId);
            if (served === undefined) {
                throw MachineError.of("PACKAGE_NOT_FOUND", `package '${packageId}' not found`);
            }

            return await this.instance.fetch(served, request, voucher);
        });
    }

    /** Hand the space store a socket's message or close its machine's host delivered. */
    async receive(request: Request): Promise<void> {
        // count active socket deliveries so idle eviction never closes mid-call
        this.#inFlight += 1;
        try {
            // wait for a ready store, except for a close, which only ends a connection, a draining store's too
            await this.start();
            if (request.method !== "DELETE") {
                await this.instance.ready();
            }

            return await this.#sockets.receive(request, this.instance.sockets);
        } finally {
            this.#inFlight -= 1;
        }
    }

    /** Serve a request to the space: its health's probes, else through its gateway. */
    async fetch(request: Request, voucher?: Voucher): Promise<Response> {
        // answer the space's liveness and readiness, as a server answers its own, while it starts too
        const mounted = SpaceMount.parse(new URL(request.url).pathname);
        const probed =
            mounted === undefined
                ? undefined
                : this.health.probe(
                      new Request(new URL(mounted.path, request.url).href, {
                          method: request.method,
                      }),
                  );
        if (probed !== undefined) {
            return probed;
        }

        // serve anything else through the gateway, a space without its own scope once it serves
        return await this.run(async () => {
            const { role } = (await this.#isInstantiated()) ? {} : (await this.ready()).start;
            if (role === "primary") {
                await this.#waitInstantiated(request.signal);
            }

            return await this.#gateway.serve(request, voucher);
        });
    }

    /** Report whether the space's own scope exists, which its instantiation records first. */
    async #isInstantiated(): Promise<boolean> {
        const [scope] = await this.database
            .select({ scope: Scope.table.scope })
            .from(Scope.table)
            .where(eq(Scope.table.scope, this.id));

        return scope !== undefined;
    }

    /** Wait until the space is instantiated, refusing it as starting past the wait. */
    async #waitInstantiated(signal: AbortSignal): Promise<void> {
        // wait for the instantiation's commit, then refuse a space still waiting with when to ask again
        const deadline = Deadline.request(
            this.machine.environment.telemetry.context.active(),
            this.machine.clock,
        );
        const waited = AbortSignal.any([signal, deadline.signal]);
        await this.database.log
            .waitUntil(() => this.#isInstantiated(), waited)
            .catch((error: unknown) => {
                // refuse a space still starting at the deadline
                if (!Deadline.isPassed(deadline.signal) || signal.aborted) {
                    throw error;
                }
                throw MachineError.of(
                    "SPACE_UNAVAILABLE",
                    `space '${this.id}' is unavailable: starting`,
                    {
                        retryAfter: SPACE_RETRY_MILLISECONDS,
                        cause: error,
                    },
                );
            });
    }

    /** Close the space, optionally parking open sockets at the host. */
    async close(options?: { readonly isParked?: boolean }): Promise<void> {
        // read earliest expiry before checking in-flight activity
        const shouldPark = options?.isParked === true;
        const until = shouldPark ? await this.#parkUntil() : undefined;

        // park synchronously only when zero requests or socket calls are in flight
        const isParked = shouldPark && this.#inFlight === 0;
        if (isParked) {
            this.machine.park(this.id, until);
        }

        return this.machine.scope.span(
            "destack.space.close",
            { "destack.space.id": this.id },
            async () => {
                try {
                    // release sockets on non-park closes
                    if (!isParked) {
                        this.machine.sockets.release(this.id);
                    }

                    // stop the store's controllers, then the instances they ran, telemetry receivers last
                    const { scope } = this.machine;
                    const receivers = Space.#mounts(this.#start?.installed ?? []).filter(
                        (each) => each.name === OTLP_MOUNT,
                    );
                    await scope.span("destack.space.close.controllers", {}, async () =>
                        this.#instance?.stopControllers(),
                    );
                    await scope.span("destack.space.close.instances", {}, () =>
                        stopInstances(
                            this.database,
                            this.id,
                            this.machine.runtime,
                            new Set(receivers.map((each) => each.installationId)),
                        ),
                    );

                    // stop the store's servers, always flushing the archive even if server close fails
                    let closeError: Error | undefined;
                    let isArchiveClean = true;
                    try {
                        await scope.span("destack.space.close.servers", {}, async () =>
                            this.#instance?.close(),
                        );
                    } catch (error) {
                        closeError = error instanceof Error ? error : new Error(String(error));
                    }
                    try {
                        if (this.archive !== undefined) {
                            isArchiveClean = await this.archive.close();
                        } else if (this.database.dialect === "sqlite") {
                            await this.database.all(sql.raw("PRAGMA wal_checkpoint(TRUNCATE)"));
                        }
                    } catch (error) {
                        if (closeError === undefined) {
                            closeError = error instanceof Error ? error : new Error(String(error));
                        } else {
                            scope.captureException(error, { isEscaped: true });
                        }
                        isArchiveClean = false;
                    }
                    if (closeError !== undefined) {
                        throw closeError;
                    }

                    // prune follower delivery rows after the archive closes
                    const replicas = await this.database
                        .select({
                            scope: replicaPosition.scope,
                            name: replicaPosition.name,
                        })
                        .from(replicaPosition);
                    await this.machine.followers.prune(
                        this.id,
                        new Set(replicas.map((entry) => `${entry.scope}:${entry.name}`)),
                    );

                    await this.#lifetime.disposeAsync();
                    if (isArchiveClean) {
                        await this.machine.recordClosed(this.id);
                    }
                    this.health.set("stopped", "the space closed");
                } catch (error) {
                    await this.#lifetime.disposeAsync();
                    this.health.set("stopped", "the space closed");
                    throw error;
                }
            },
        );
    }

    /** Read the earliest future expiry across active credentials, grants, and relationships. */
    async #parkUntil(): Promise<number | undefined> {
        // query the minimum future expiry from SQL and active credentials
        const now = this.machine.clock.now();
        const [[grantRow], [relationshipRow]] = await Promise.all([
            this.database
                .select({ earliest: min(accessGrant.expiresAt) })
                .from(accessGrant)
                .where(gt(accessGrant.expiresAt, now)),
            this.database
                .select({ earliest: min(accessRelationship.expiresAt) })
                .from(accessRelationship)
                .where(gt(accessRelationship.expiresAt, now)),
        ]);
        const candidates = [
            this.#instance?.earliestExpiry(),
            grantRow?.earliest ?? undefined,
            relationshipRow?.earliest ?? undefined,
        ].filter((value): value is number => value !== undefined);

        return candidates.length === 0 ? undefined : Math.min(...candidates);
    }

    /** Wake the closed spaces that follow this one after each commit. */
    async #wakeFollowers(signal: AbortSignal): Promise<void> {
        // wake followers behind the latest commit, backing off on transient database errors
        const backoff = new Backoff(
            RetryPolicy.of({ maximumInterval: 60_000 }),
            this.machine.clock,
            { online: (abort) => waitAborted(abort) },
            () => 1,
        );
        let lastSequence = -1;
        while (!signal.aborted) {
            try {
                const { sequence } = await this.database.log.position();
                if (sequence > lastSequence) {
                    await this.machine.wakeBehindFollowers(this.id, sequence);
                    lastSequence = sequence;
                }
                backoff.reset();
                const observed = lastSequence;
                await this.database.log.waitUntil(
                    async () => (await this.database.log.position()).sequence > observed,
                    signal,
                );
            } catch (error) {
                if (signal.aborted) {
                    return;
                }
                this.machine.scope.captureException(error, { isEscaped: true });
                backoff.fail();
                await backoff.wait(signal).catch(() => undefined);
            }
        }
    }

    /** Retain the builds the space runs, waits for or has in open pages in the machine's builds. */
    async #root(
        installed: readonly InstallationBuild[],
        unavailable: readonly Digest[],
    ): Promise<void> {
        // read the images it runs and ran before
        const images = installed.flatMap((each) =>
            each.previous === undefined ? [each.image] : [each.image, each.previous.image],
        );
        const revisions = await this.revisions();
        const ran = revisions.map((each) => each.image);
        await this.machine.cache.retain(this.id, [...images, ...unavailable, ...ran]);
    }

    /** List the images that the space runs or ran before, those that the machine still has. */
    async revisions(): ReturnType<typeof InstallationRevision.recent> {
        // read what the space ran, then leave out the images the machine deleted since
        const images = await InstallationRevision.recent(this.database);
        const { builds } = this.machine;
        const stores = await Promise.all(
            images.map(({ image }) =>
                builds.storeOf({ kind: "image", digest: image }, packageRuntime.RUNTIMES),
            ),
        );

        return images.filter((_, position) => stores[position] !== undefined);
    }

    /** Apply a primary's installed set and report it, answering the failure of any start. */
    async #applyServed(signal: AbortSignal): Promise<Error | undefined> {
        // read the start's role
        const serving = present(this.#start, `the serving of ${this.id}`);
        let unavailable: readonly Digest[] = [];
        let failed: readonly string[] = [];
        let retried: readonly string[] = [];

        // report a leaving space up
        if (serving.role === "leaving") {
            this.health.set("up", "it is leaving this machine");
        }
        // report a standby up
        else if (serving.role === "standby") {
            this.health.set("up", "it follows its primary as standby");
        }
        // apply a primary's installed set and report it up
        else {
            const { scope } = this.machine;
            const installed = await scope.span("destack.space.serve.installed", {}, () =>
                this.installed("forges"),
            );
            unavailable = installed.unavailable;
            await scope.span("destack.space.serve.root", {}, () =>
                this.#root(installed.installed, installed.unavailable),
            );
            const rows = await this.#serveInstallations(installed, signal);
            const unsupported = new Set(
                [...(this.#runs?.runs.values() ?? [])].flatMap(({ installationId, outcome }) =>
                    outcome.kind === "failed" && Space.#isUnsupported(outcome.error)
                        ? [installationId]
                        : [],
                ),
            );
            const failedRows = rows.filter((row) => this.#failed.has(row.id));
            failed = failedRows.map((row) => row.name);
            retried = failedRows.filter((row) => !unsupported.has(row.id)).map((row) => row.name);

            // report a space with missing builds as starting
            if (unavailable.length > 0) {
                this.health.set("starting", `it waits for builds ${unavailable.join(", ")}`);
            }
            // report a space with every build as up
            else {
                this.health.set(
                    "up",
                    failed.length === 0
                        ? "the space serves its installed set"
                        : `the space serves its installed set except ${failed.join(", ")}`,
                );
            }
        }

        // retry once a build the space's forges cannot answer yet arrives, as an image pull backs off
        if (unavailable.length > 0) {
            throw InstallationError.of(
                "BUILD_UNAVAILABLE",
                `space '${this.id}' is unavailable: waits for builds '${unavailable.join(", ")}'`,
            );
        }
        // retry the starts that may succeed on the loop's backoff
        if (retried.length > 0) {
            const names = retried.join(", ");

            return InstallationError.of(
                "SERVING_UNAVAILABLE",
                `space '${this.id}' is unavailable: installations '${names}' did not start`,
            );
        }

        return undefined;
    }

    /** Read a primary's installed set from the machine's builds or forges, without absent ones. */
    async installed(source: "machine" | "forges"): Promise<{
        readonly rows: readonly Installation[];
        readonly installed: readonly InstallationBuild[];
        readonly unavailable: readonly Digest[];
        readonly failed: ReadonlyMap<Identifier<"installation">, unknown>;
    }> {
        // open the image each installation runs, noting an unavailable one
        const unavailable: Digest[] = [];
        const open = async (packageId: PackageId, image: Digest) => {
            // open the root of an image the machine keeps whole, as a pull may need this start to serve
            if (source === "machine") {
                const isLoadable = await this.isLoadable(image);
                if (!isLoadable) {
                    unavailable.push(image);
                }

                return isLoadable ? await this.builds.root(image) : undefined;
            }
            // pull an image
            else {
                return await this.root(packageId, image).catch((error: unknown) => {
                    // note an image its forge cannot answer yet, as a file or a build it lacks
                    const failure = Failure.of(error);
                    const isUnavailable =
                        PackageError.is(error, "FILE_UNAVAILABLE") ||
                        (failure.domain === "@destack/forge" &&
                            failure.reason === "BUILD_NOT_FOUND");
                    if (!isUnavailable) {
                        throw error;
                    }

                    // log the build with its package, then note it
                    this.machine.scope.log.info("destack.space.build.missed", {
                        "destack.space.id": this.id,
                        "destack.package.id": packageId,
                        "destack.build.image": image,
                        "error.message": failure.message,
                    });
                    unavailable.push(image);

                    return undefined;
                });
            }
        };
        const { rows, installed, failed } = await this.installations(open);

        return { rows, installed, unavailable, failed };
    }

    /** Report to the universe that the space serves once its Home is decided. */
    async #reportServing(): Promise<void> {
        // wait until Home is decided, leaving a space without installations
        const rows = await this.database
            .snapshot()
            .read(installation.table)
            .findMany({ where: { scope: this.id, deletedAt: { isNull: true } } });
        const home = rows.find(({ name }) => name === HOME_INSTALLATION);
        const isWaiting = home !== undefined && installation.progress(home) === "waiting";
        if (rows.length === 0 || isWaiting) {
            return;
        }

        // read the placement, reported once at its current epoch, leaving a space that lost it
        const placed = await this.machine.directory.placement(this.id);
        if (placed === undefined || placed.status === "serving") {
            return;
        }
        const { placement } = placed;

        // push the initial copy before reporting serving so serving always implies a copy
        if (this.archive !== undefined && !this.archive.isArchived) {
            await this.archive.sync();
        }

        // report it at the placement's epoch
        const attributes = { "destack.space.id": this.id };
        await this.machine.scope.span("destack.space.serve.report", attributes, () =>
            this.session(this.machine.credential).client(accountPackage).placement.report({
                accountId: placement.scope,
                id: this.id,
                epoch: placement.epoch,
                status: "serving",
            }),
        );
    }

    /** Read the installation a request reaches, holding it while that installation deploys. */
    async waitServing(
        resolve: () => Promise<Installation>,
        signal: AbortSignal,
    ): Promise<Installation> {
        // answer at once, holding only an installation not served yet, from the generation it read
        const generation = this.database.state.commits.generation;
        const first = await Space.#attempt(resolve);
        if ("served" in first) {
            return first.served;
        }

        // read again after each change of installations and spaces, until it serves or the wait ends
        const watched = [installation.table, accountObject.space.table];
        const tables = new Set(watched.map((table) => table[TABLE].sqlName));
        const { environment } = this.machine;
        const deadline = Deadline.request(
            environment.telemetry.context.active(),
            environment.clock,
        );
        const waited = AbortSignal.any([signal, deadline.signal]);
        let served: Installation | undefined;
        const waiting = this.database.log.waitUntil(
            async (changed) => {
                const attempt = [...changed].some((name) => tables.has(name))
                    ? await Space.#attempt(resolve)
                    : undefined;
                served = attempt !== undefined && "served" in attempt ? attempt.served : undefined;

                return served !== undefined;
            },
            waited,
            { generation, tables: watched },
        );

        // refuse as not served yet once the wait ends
        await waiting.catch((error: unknown) => {
            throw Deadline.isPassed(deadline.signal) && !signal.aborted ? first.error : error;
        });

        return present(served, "a served installation");
    }

    /** Read an installation once, taking a refusal as not served yet apart from other failures. */
    static async #attempt(
        resolve: () => Promise<Installation>,
    ): Promise<{ readonly served: Installation } | { readonly error: unknown }> {
        return resolve().then(
            (served) => ({ served }),
            (error: unknown) => {
                if (!InstallationError.is(error, "INSTALLATION_UNAVAILABLE")) {
                    throw error;
                }

                return { error };
            },
        );
    }

    /** Wait until an installation of the space is current and served, refusing once aborted. */
    async waitServed(name: string, signal: AbortSignal): Promise<void> {
        // wake on changes of installations
        const installations = installation.table[TABLE].sqlName;
        const waiting = this.database.log.waitUntil(
            async (tables) => {
                // skip commits that change no installation
                if (!tables.has(installations)) {
                    return false;
                }

                // read the installation by its name, current once this start serves its latest revision
                const snapshot = this.database.snapshot();
                const installed = await snapshot
                    .read(installation.table)
                    .findFirst({ where: { scope: this.id, name } });

                return (
                    installed !== undefined &&
                    installation.progress(installed) === "current" &&
                    Installation.isServed(installed)
                );
            },
            signal,
            { tables: [installation.table] },
        );

        // refuse an unserved installation
        await waiting.catch((error: unknown) => {
            if (!signal.aborted) {
                throw error;
            }
            const { status, reason } = this.health;
            throw MachineError.of(
                "INSTALLATION_UNAVAILABLE",
                `installation '${name}' of space '${this.id}' is unavailable: serves nothing yet, as the space is ${status} ('${reason}')`,
                { cause: error },
            );
        });
    }

    /** Restart the workload in a changed role, and answer the role. */
    async restartIfRoleChanged(): Promise<SpaceRole> {
        // read the role, and reload a start serving another
        const role = await this.role();
        const serving = this.#start;
        if (serving !== undefined && role !== serving.role) {
            // release the space's sockets once it stops serving here as primary, its clients resuming at its primary
            if (serving.role === "primary") {
                this.machine.sockets.release(this.id);
            }
            await this.#restart(serving, "its role changed");
        }

        return role;
    }

    /** Reload a start, marking the space down with the cause once the new start fails. */
    async #restart(start: SpaceStart, cause: string): Promise<void> {
        try {
            await start.context.reload();
        }
        // report the failure, and mark the space down while it serves the stale start
        catch (error) {
            this.machine.scope.captureException(error, { isEscaped: true });
            this.health.set(
                "down",
                `${cause}, and it cannot restart: ${Failure.of(error).message}`,
            );
        }
    }

    /** Read the mounts the installed set's packages declare. */
    static #mounts(installed: readonly InstallationBuild[]): Mount[] {
        return installed.flatMap((entry) => {
            // read the mounts the package declares, none for a library
            const { id: installationId } = entry.installation;
            const packageId = PackageId.parse(entry.installation.packageId);
            const mounts = PackageDescription.find(entry.declarations)?.mounts ?? {};

            return Object.entries(mounts).map(([name, mount]) => ({
                installationId,
                packageId,
                name,
                path: mount.path,
            }));
        });
    }

    /** Find the one installation serving a package here, holding while it deploys. */
    installation(packageId: PackageId, signal: AbortSignal): Promise<Installation> {
        // read the packages serving it at each attempt, as workloads serve theirs after the store
        return this.waitServing(
            () =>
                Installation.requireServing(this.database, {
                    spaceId: this.id,
                    packageId,
                    packages: this.#servingPackages(packageId),
                }),
            signal,
        );
    }

    /** List the packages serving a package here: itself and each serving its protocols. */
    #servingPackages(packageId: PackageId): PackageId[] {
        // read the protocols of the store's own packages and of the workloads'
        const stored = this.instance.packages.map(
            (handle) => [handle.id, handle.protocols.map((protocol) => protocol.id)] as const,
        );
        const installed = this.#current().installed.map(
            (entry) =>
                [
                    entry.installation.packageId,
                    PackageDescription.find(entry.declarations)?.protocols ?? [],
                ] as const,
        );

        // take the package and each one serving its protocols
        const others = [...stored, ...installed]
            .filter(([, protocols]) => protocols.includes(packageId))
            .map(([served]) => served);

        return [packageId, ...others];
    }

    /** List the mounts an installation the space serves declares. */
    mounts(installationId: Identifier<"installation">): readonly Mount[] {
        return Space.#mounts(this.#current().installed).filter(
            (each) => each.installationId === installationId,
        );
    }

    /** Publish each of an account's packages in a stored image for a caller, moving a channel. */
    async publish(
        store: BuildStore,
        image: Digest,
        account: AccountReference,
        channel: string,
        commit: string,
        caller: Caller,
        requested: ConsentRequest,
    ): Promise<readonly PackageRelease[]> {
        // push the image and publish the account's packages in it, for the caller under the grant the space asks
        const home = Account.home(account.id);
        const session = this.session(this.onBehalfOf(caller, requested));
        const registry = session.client(registryPackage, {
            partition: home,
            url: this.machine.directory,
        });

        // skip pushing and releasing when the image matches the newest unyanked release in this home
        const read = await store.image(image);
        const root = await store.get(read.root);
        if (this.id === home && BuildManifest.isPackage(root)) {
            const published = await this.database
                .snapshot()
                .read(registryObject.release.table)
                .findMany({ where: { parent: { id: root.package.id } } });
            const newest = published.toSorted((left, right) =>
                Version.compare(right.version, left.version),
            )[0];
            if (newest !== undefined && newest.yankedAt === null) {
                const previous = (await store.contains(newest.image))
                    ? await store.get((await store.image(newest.image)).root)
                    : undefined;
                const asNewest = await BuildImage.atVersion(
                    read,
                    root,
                    Version.parse(newest.version),
                    this.machine.environment.crypto,
                    previous?.destack,
                );
                if (asNewest === newest.image) {
                    return [];
                }
            }
        }
        await this.machine.cache.push(store, image, account.id, session.fetch(registryPackage.id));
        const published = await registry.package.publish({
            spaceId: home,
            account,
            channel,
            images: [image],
            commit,
        });

        return published.releases;
    }

    /** Lease a repository to read as the space, at the home of the account owning it. */
    async lease(repositoryId: Identifier<"repository">): Promise<Lease> {
        const home = await findOwnerHome(this.machine, registryObject.repository, repositoryId);

        return this.#registry(home).repository.pull({ spaceId: home, id: repositoryId });
    }

    /** Exchange the space's token for a caller's under a grant, refused without consent. */
    async exchange(caller: Caller, requested: ConsentRequest): Promise<string> {
        // exchange at the account's home, as the actor for the caller's subject (RFC 8693)
        const home = Account.home(await this.account());
        const subject = this.#subject(caller);
        const space = principal.space.reference(Scope.universe.id, this.id);

        return this.identityOf(space).exchange(registryPackage.id, {
            subject: subject.subject,
            partition: home,
            ...(subject.grants.length === 0 ? {} : { grants: subject.grants }),
            requested,
        });
    }

    /** Read the subject the space acts for: a person or a delegate, refusing any other caller. */
    #subject(caller: Caller): ExchangeSubject {
        const subject = Exchange.of(caller);
        if (subject === undefined || Caller.isAnonymous(subject)) {
            throw MachineError.of(
                "SUBJECT_DENIED",
                "acting on behalf is forbidden: the space acts for a person or a delegate alone",
            );
        }

        return subject;
    }

    /** Read the author a person's commit through the space names: their name and handle. */
    async author(subject: Subject): Promise<GitAuthor> {
        // refuse a subject who is no person
        if (!principal.user.is(subject)) {
            throw InstallationError.of(
                "PERMISSION_DENIED",
                "commit is forbidden: a commit names a person",
            );
        }

        // read the person's own account, which has their handle and name
        const personal = present(
            await this.database
                .snapshot()
                .read(accountObject.account.table)
                .findFirst({ where: { id: accountObject.Account.personal(subject.id) } }),
            `the personal account of '${subject.id}'`,
        );

        return GitAuthor.of(personal);
    }

    /** Identify the machine running the space's work, refusing a space without a runner. */
    runner(): Identifier<"machine"> {
        // refuse work no machine of the space runs
        if (!this.machine.isRunner) {
            throw InstallationError.of("RUNNER_BLOCKED", "cannot run the work: missing runner");
        }

        return this.machine.id;
    }

    /** Call the registry in a home as the space. */
    #registry(home: Identifier<"space">): ObjectClient<ObjectsOf<typeof registryPackage>> {
        // sign as the space for the home's stack, which verifies peer calls
        const self = principal.space.reference(Scope.universe.id, this.id);
        const session = this.session(this.identityOf(self));
        const place = { partition: home, url: this.machine.directory };
        const endpoint = session.endpoint(registryPackage.id, place);
        const fetch = session.fetch(installationPackage.id, { partition: home });

        return ObjectCollection.http(
            registryPackage,
            { ...endpoint, fetch },
            this.machine.environment,
        );
    }

    /** Forward an instance's telemetry export, stamped with its installation and instance. */
    async telemetry(spec: InstanceSpec, signal: OtlpSignal, body: unknown): Promise<void> {
        const gateway = await this.gateway();
        await gateway.telemetry(spec, signal, body);
    }

    /** Forward a telemetry export to each installation that receives it. */
    async observe(signal: OtlpSignal, body: unknown): Promise<void> {
        // read the installations taking exports
        const self = principal.space.reference(Scope.universe.id, this.id);
        const receivers = Space.#mounts(this.#current().installed).filter(
            (each) => each.name === OTLP_MOUNT,
        );
        for (const receiver of receivers) {
            // post the export below the receiver's mount, refusing a failed answer
            const url = new URL(`${receiver.path}/${signal}`, this.machine.origin);
            const request = new Request(url.href, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify(body),
            });
            const response = await this.call(receiver.packageId, request, async () =>
                this.identityOf(self).authentication(receiver.packageId, this.id),
            );
            const answer = await response.text();
            if (!response.ok) {
                throw MachineError.of(
                    "TELEMETRY_UNAVAILABLE",
                    `the telemetry receiver is unavailable: refused a '${signal}' export with ${response.status} '${answer}'`,
                );
            }
        }
    }

    /** Append an account's uses of a page of readings at its payer's home, as the machine. */
    async append(page: CursorPage): Promise<void> {
        const { directory, environment } = this.machine;
        const session = this.session(this.machine.credential);
        for (const use of await foldUsage(page, environment.crypto)) {
            // record the usage in the payer's scope at its home, whose seller reads it by grant
            const payer = await session.client(accountPackage).placement.payer({
                accountId: use.accountId,
                id: this.id,
            });
            const stack = session.client(installationPackage, { partition: payer, url: directory });
            await stack.usage.append({ ...use, accountId: payer });
        }
    }

    /** Read what the current start of the workload serves with, refusing before it serves. */
    #current(): SpaceStart {
        return present(this.#start, `the workload of ${this.id}`);
    }
}

/** Resolve a local SQLite database reference to a filesystem path, absent for non-file hosts. */
function localDatabasePath(
    databases: Pick<Machine["databases"], "resolve">,
    reference: string,
): string | undefined {
    const resolved = databases.resolve?.(reference);
    if (resolved === undefined) {
        return undefined;
    }

    return resolved.startsWith("file://") ? fileURLToPath(resolved) : resolved;
}

/** A machine's space, which the process running the machine binds for its workload. */
export const machineSpace = new ResourceHandle<Space>(import.meta.destack.package, "space");

/** The workload of one space a machine serves. */
export const spaceWorkload = defineWorkload({
    name: "machine",
    start: (context) => machineSpace.get(context.resources).serve(context),
});
