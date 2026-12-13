import {
    installation,
    Binding,
    bucket,
    build,
    Build,
    database,
    Database,
    dependency,
    deployment,
    Deployment,
    instance,
    installationRevision,
    InstallationRevision,
    Installation,
    type PackageRequirement,
    ObjectBindingKind,
    type Serving,
    type ServingReason,
    SPACE_PROVIDER,
    type SpaceProvider,
    StoreProvider,
} from "@destack/installation/object";
import { TelemetryScope } from "@destack/telemetry";
import { repository } from "@destack/registry/object";
import { findOwnerHome } from "../machine/registry.ts";
import type * as packageRuntime from "@destack/package/runtime";
import {
    type defineDatabase,
    and,
    Condition,
    eq,
    isNotNull,
    isNull,
    type Relation,
    TABLE,
} from "@destack/db";
import { Failure } from "@destack/error";
import { openStore, ownServers, spaceProviders } from "./store.ts";
import {
    type UniverseDirectory,
    type ExternalStorage,
    type Voucher,
    Health,
    type HealthState,
    type ImplementationInput,
    implementPackage,
    ObjectSink,
    type ObjectStore,
    type PackageHandler,
    type PackageImplementation,
    type PackageServer,
    RemoteStore,
} from "@destack/object/server";
import {
    ObjectType,
    CallKey,
    type CursorPage,
    Egress,
    Isolate,
    InstallationBinding,
    InstallationMount,
    ObjectDescription,
    type Package,
    PackageDescription,
    PackageMount,
    type ProcedureRouter,
    Provisioned,
    type Signer,
    SpaceMount,
    ScopePath,
} from "@destack/object";
import {
    AccessContext,
    accessGrant,
    type Authentication,
    Caller,
    CONTAINED,
    Grant,
    principal,
    Authorization,
} from "@destack/access";
import { Exchange, type ExchangeSubject } from "@destack/access/token";
import { type Identity, IdentityKeystore, type IdentityRegistry } from "@destack/account/identity";
import { SpaceAddress, type UniverseOrigin } from "@destack/account/address";
import accountPackage from "@destack/account/package";
import {
    type Controller,
    type ControllerSet,
    type Cursor,
    type DatabaseConnection,
    type Projection,
    type Reconciliation,
    type Snapshot,
    type Transaction,
} from "@destack/db/database";
import { BOOTSTRAP_PACKAGES, MAIN_DATABASE } from "@destack/installation/declare";
import { DeclarationReference } from "@destack/package/declare";
import { Setting } from "@destack/setting";
import { SettingValue } from "@destack/setting/object";
import installationPackage from "@destack/installation/package";
import {
    Deadline,
    HostAddress,
    type Network,
    type SocketAddress,
    WebSocketUpgrade,
    Telemetry,
} from "@destack/environment";
import type { Deriver } from "@destack/identity";
import {
    defineWorkload,
    type Hibernation,
    InstallationRoot,
    PackageContext,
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
import type { CatalogueBucketHost } from "@destack/bucket/provider";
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
import { graph, PackageId, PackageRelease, Sandbox } from "@destack/package";
import {
    canonicalize,
    Digest,
    type Identifier,
    type JsonValue,
    nth,
    present,
    schema,
} from "@destack/schema";
import {
    type ObjectReference,
    type ObjectTypeReference,
    REQUEST_LIFETIME_MILLISECONDS,
    RequestId,
    Scope,
    Subject,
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
import connectionPackage from "@destack/connection/client";
import type { ConnectionLease } from "@destack/connection/object";
import { BUILD_COMPILE } from "../installation/compile.ts";
import { PartitionRemote } from "./remote.ts";
import { BuildBundle } from "@destack/build/bundle";
import { BuildStore } from "@destack/build/store";
import type { Volume } from "./storage.ts";
import { PackageError } from "@destack/package/error";
import { serveS3 } from "../resource/s3.ts";
import { ProviderIndex } from "../resource/resource.ts";
import { SpaceTransfer } from "../transfer/transfer.ts";
import { stopInstances } from "../deployment/deployment.ts";
import { InstallationController } from "../installation/controller.ts";
import type { Binder } from "../resource/binding.ts";
import type { SpaceRole } from "./placement.ts";
import type { OtlpSignal } from "@destack/telemetry/otlp";
import { type ExchangeTarget, Gateway } from "../gateway/index.ts";
import { DRAIN_TIMEOUT_MILLISECONDS, type Machine } from "../machine/index.ts";
import { foldUsage, type Measurement, MeterReader } from "../meter/index.ts";
import { MachineError } from "../error/index.ts";
import {
    GRANT_DETAIL,
    type GrantDetail,
    type PermissionPrompt,
} from "@destack/account/authentication";
import * as accountObject from "@destack/account/object";
import { Account, AccountReference, HOME_INSTALLATION } from "@destack/account/object";
import * as stackObject from "@destack/installation/object";

/** An assignment's placement, whose space its change touches. */
const ASSIGNMENT_PLACEMENT: Relation = {
    table: accountObject.placement.table,
    cardinality: "one",
    on: { kind: "key", column: "id", parent: "placementId" },
};

/** The origin in-process installations call their space's stack service at, in process. */
const STACK_ORIGIN = "http://stack.localhost";

/** The milliseconds a caller waits before asking again for a space not instantiated yet. */
export const SPACE_RETRY_MILLISECONDS = 1000;

/** The redirects a fetch follows at most, as the Fetch standard limits them. */
const MAX_REDIRECTS = 20;

/** The HTTP statuses a fetch follows as redirects. */
const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);

/** The headers a redirect drops toward another origin, as the Fetch standard's credentials. */
const CREDENTIAL_HEADERS = ["authorization", "cookie", "proxy-authorization"];

/** The headers describing a request's body, which a redirect drops with the body (Fetch 4.4). */
const BODY_HEADERS = [
    "content-encoding",
    "content-language",
    "content-length",
    "content-location",
    "content-type",
];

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
    /** The declarations of the build the machine runs. */
    readonly declarations: graph.Declaration[];
}

/** One run of an installation within a start: its id, load, server or isolate and connections. */
interface InstallationRun {
    /** The installation's identifier. */
    readonly installationId: Identifier<"installation">;
    /** The connections the run opened, closed once the start keeps it no longer. */
    readonly connections: DisposableStack;
    /** Its build's load: a trusted server or none, an isolate, or why it failed. */
    readonly load:
        | { readonly kind: "host"; readonly server: PackageImplementation | undefined }
        | { readonly kind: "isolate" }
        | { readonly kind: "failed"; readonly error: unknown };
    /** The server or isolate running it, or why it failed to load or start. */
    readonly outcome:
        | {
              readonly kind: "server";
              readonly server: PackageServer;
              /** Starts what renders its views in the store's process. */
              readonly views: () => Promise<WorkloadImplementation["view"]>;
          }
        | {
              readonly kind: "isolate";
              readonly isolate: Isolate;
              /** Starts what renders a trusted package's views in the store's process. */
              readonly views: (() => Promise<WorkloadImplementation["view"]>) | undefined;
          }
        | {
              readonly kind: "failed";
              readonly reason: Extract<ServingReason, "LoadFailed" | "StartFailed">;
              readonly error: unknown;
          };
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
    /** The installations a primary serves at the start, from the machine's builds. */
    readonly installed: readonly InstallationBuild[];
    /** The builds of the distribution's releases of the bootstrap packages, by package. */
    readonly bootstrap: ReadonlyMap<PackageId, BuildReader>;
    /** The mounts the served installations declare. */
    mounts: readonly Mount[];
    /** The space's store, once it serves. */
    readonly store: PromiseWithResolvers<ObjectStore>;
    /** The gateway routing the installations' calls, once the store serves. */
    readonly gateway: PromiseWithResolvers<Gateway>;
    /** The connections the start opened, closed as it retires. */
    readonly connections: DisposableStack;
    /** The start's remotes of scopes at other homes, by scope. */
    readonly remotes: Map<string, PartitionRemote>;
}

/** An installed server as a start reads it once: its types, its providers and its server. */
interface ServerRead {
    /** The package's types, the handled ones in place, and the providers it serves. */
    readonly package: {
        readonly objects: readonly ObjectType[];
        readonly providers: ImplementationInput["providers"];
    };
    /** The resolved server. */
    readonly server: PackageServer;
    /** Whether the server provides, binds or provisions what the space's own servers read. */
    readonly isProviding: boolean;
}

/** A space a machine hosts: its identity, storage, placement, installations and workload. */
export class Space {
    /** The space. */
    readonly id: Identifier<"space">;
    /** The machine hosting the space. */
    readonly machine: Machine;
    /** The space's volume on its machine: its database, events, blobs, buckets and sockets. */
    readonly volume: Volume;
    /** The keystore of the space's keys under the machine's keyring. */
    readonly keystore: IdentityKeystore;
    /** The universe the space's machine enrolled at. */
    readonly universe: UniverseOrigin;
    /** The space's own builds, over the machine's bundled layer and builds. */
    readonly builds: BuildStore;
    /** The import maps of the space's images, by image, runtime and base, each mapped once. */
    readonly #maps = new Map<string, Promise<ImportMap>>();
    /** The images pulled into the machine's builds or pulling, by image. */
    readonly #pulled = new Map<Digest, Promise<BuildImage>>();
    /** The root build of each image opened, by image, read once with the lists it parsed. */
    readonly #roots = new Map<Digest, Promise<BuildReader>>();
    /** The opened dependency builds of each image, by image. */
    readonly #dependencies = new Map<Digest, Promise<BuildReader[]>>();
    /** Whether the space serves every installation at its revision, and why not. */
    readonly health: Health;
    /** The identities of the space and its installations, reusing their tokens, by subject. */
    readonly #identities = new Map<string, Identity>();
    /** The failure each installation serving nothing reported last, by installation. */
    readonly #failed = new Map<Identifier<"installation">, string>();
    /** The current start's installation runs, by installation, revision, image and capabilities. */
    #runs:
        | { readonly start: SpaceStart; readonly runs: ReadonlyMap<string, InstallationRun> }
        | undefined;
    /** The last reconciled installation state key for the current start. */
    #servedState: { readonly start: SpaceStart; readonly key: string } | undefined;
    /** The space's running workload, once started. */
    #instance: WorkloadInstance | undefined;
    /** The space store's side of its machine's sockets, absent where the runtime keeps them. */
    #hibernation: Hibernation | undefined;
    /** The workload's current start. */
    #start: SpaceStart | undefined;
    /** Each installed server the current start read, by the server. */
    #reads = new Map<PackageServer, ServerRead>();
    /** The current start's own servers, with the installed servers they read. */
    #own:
        | {
              readonly over: readonly PackageServer[];
              readonly servers: readonly PackageServer[];
              readonly control: (store: ObjectStore) => readonly ControllerSet[];
          }
        | undefined;

    /** Host a space over its volume on a machine, its keys under the machine's keyring. */
    constructor(
        fields: Pick<Space, "id" | "machine" | "volume" | "universe"> & {
            /** The universe's registry of identities, which the space's keystore publishes to. */
            readonly identities: IdentityRegistry;
        },
    ) {
        // set the space, its machine and storage, and its keys under the machine's keyring
        this.id = fields.id;
        this.machine = fields.machine;
        this.volume = fields.volume;
        this.universe = fields.universe;
        this.builds = new BuildStore({
            blobs: fields.volume.blobs,
            environment: fields.machine.environment,
            layer: fields.machine.builds.layer,
            sources: [fields.machine.builds],
            pull: (packageId, digest) =>
                fields.machine.pull(packageId, { kind: "manifest", digest }, "all"),
        });
        this.keystore = new IdentityKeystore(
            fields.machine.keyring,
            fields.identities,
            fields.machine.environment,
        );
        this.health = new Health(fields.id, fields.machine.environment.telemetry);
    }

    /** The space's database. */
    get database(): DatabaseConnection {
        return this.volume.database;
    }

    /** Open a space on its machine and start its workload. */
    static start(machine: Machine, id: Identifier<"space">): Promise<Space> {
        // start the space in a span of its own, linked to the pass that asked for it
        const { telemetry } = machine.environment;

        return Telemetry.detach(telemetry, (links) =>
            machine.scope.span(
                "destack.space.start",
                { "destack.space.id": id },
                async () => {
                    // open the space's volume
                    const volume = await machine.storage.open(id);
                    try {
                        const { environment } = machine;
                        const space = new Space({
                            id,
                            machine,
                            volume,
                            universe: await machine.universe(),
                            identities: await machine.identities(),
                        });

                        // keep the space store's sockets at the machine's host, sending through it in this process
                        space.#hibernation = machine.hibernation?.instance(id);

                        // start the machine workload serving the space
                        space.#instance = await WorkloadInstance.start(spaceWorkload, {
                            environment,
                            ...(space.#hibernation === undefined
                                ? {}
                                : { hibernation: space.#hibernation }),
                            resources: new ResourceContext().bind(machineSpace, space),
                            callKey: () => space.callKey(),
                            ...(machine.alarm === undefined ? {} : { alarm: machine.alarm }),
                            ...(machine.memory === undefined
                                ? {}
                                : { ephemeral: machine.memory(id) }),
                            serverOptions: (handle) => ({
                                environment,
                                authenticate: (request) =>
                                    machine.authenticate(request, handle.id, id),
                                authorizeMachine: (call) => machine.authorizeSpace(call),
                                drainTimeout: DRAIN_TIMEOUT_MILLISECONDS,
                                instance: id,
                            }),
                        });

                        return space;
                    }
                    // close the space's volume when its start fails, as a close does
                    catch (error) {
                        await volume.close();
                        throw error;
                    }
                },
                { links },
            ),
        );
    }

    /** Prepare a start of the space's workload: its role, buckets, forge, remote and jobs. */
    prepare(context: WorkloadContext): Promise<SpaceStart> {
        return this.machine.scope.span(
            "destack.space.prepare",
            { "destack.space.id": this.id },
            async () => {
                // open the space's keys, and serve its buckets over S3 with credentials its root secret derives
                const { volume, machine } = this;
                await this.open();
                const buckets = volume.buckets(async (scope) => {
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

                // start serving a primary's applied installations, following the forge's references on a building machine
                const role = await this.role();
                const { installed, unavailable } =
                    role === "primary"
                        ? await this.installed("machine")
                        : { installed: [], unavailable: [] };
                await this.#root(installed, unavailable);

                // close the start's connections as it retires
                const connections = new DisposableStack();
                context.defer(() => connections.dispose());
                const remote = this.remote(connections);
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
                    external: volume.graphs(this.builds),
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
                    cursors: isMetered
                        ? [
                              // append each account's uses of a page an hour at a time, kept while a billing call may retry
                              stackObject.reading.cursor("metering", (page) => this.append(page), {
                                  hold: { milliseconds: REQUEST_LIFETIME_MILLISECONDS },
                                  batch: { hours: 1 },
                              }),
                          ]
                        : [],
                    installed,
                    bootstrap: await Space.#bootstrap(machine),
                    mounts: Space.#mounts(installed),
                    store: Promise.withResolvers(),
                    gateway: Promise.withResolvers(),
                    connections,
                    remotes: new Map(),
                };
                this.#start = start;
                this.#reads = new Map();
                this.#own = undefined;

                return start;
            },
        );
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
                    const { servers, isolates } = await this.#servers(start.installed, start);
                    const store = openStore(this, start, this.#storeServers(servers), isolates);
                    start.store.resolve(store);
                    start.gateway.resolve(new Gateway(this, start, store));

                    return {
                        packages: store.packages,
                        store,
                        control: () => present(this.#own, "the space's own servers").control(store),
                    };
                }
                // mark the space down and refuse its waits with why
                catch (error) {
                    this.health.set("down", `it cannot start: ${Failure.of(error).message}`);
                    const refusal = present(this.health.refusal(), "the refusal of a space down");
                    start.store.reject(refusal);
                    start.gateway.reject(refusal);
                    start.store.promise.catch(() => undefined);
                    start.gateway.promise.catch(() => undefined);
                    throw error;
                }
            },
            { level: "info" },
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
            return this.root(packageId, await this.machine.resolve(packageId, version));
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
        const builds = await Promise.all(packageIds.map((packageId) => machine.build(packageId)));

        return new Map(packageIds.map((packageId, index) => [packageId, nth(builds, index)]));
    }

    /** List the start's servers: the stack's, access's and settings', then the installed ones. */
    #storeServers(installed: readonly PackageServer[]): readonly PackageServer[] {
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
                      ...ownServers(
                          this,
                          start,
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
    #readServer(served: PackageServer): ServerRead {
        // read the package's definition once, serving it as a static one
        const { implementation: server } = served;
        const context = served.kind === "installation" ? served.server : undefined;
        const definition = server.definition(PackageContext.of(context, this.volume.blobs));
        const resolved = implementPackage(server.package, definition);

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

    /** Read what the space used over an interval, with the traffic the machine counted for it. */
    async measure(from: number, to: number): Promise<Measurement[]> {
        return this.volume.measure(this.buckets, from, to, this.machine.traffic);
    }

    /** Send an installation's call out through the current start's gateway. */
    async #egress(caller: EgressCaller, request: Request): Promise<Response> {
        return (await this.#current().gateway.promise).send(caller, request);
    }

    /** Run an installation's hooks in an isolate, their calls sent through the gateway. */
    #isolate(
        row: Installation,
        server: ServerContext,
        declarations: readonly graph.Declaration[],
    ): Isolate {
        return new Isolate({
            server,
            declarations,
            send: async (request) => (await this.#current().gateway.promise).hook(row.id, request),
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
    open(): Promise<void> {
        // open the space's keys and replicas in its span
        return this.machine.scope.span(
            "destack.space.open",
            { "destack.space.id": this.id },
            async () => {
                // start the identity of a space placed here without keys on the machine yet
                const { keystore } = this;
                const isRetained = await keystore.hasKeys(this.database, this.id);
                if ((await this.role()) === "primary" && !isRetained) {
                    await keystore.generate(this.database, this.id);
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

        // take an installation's applied release, else the release it pins, else the distribution's
        return Object.fromEntries(
            packageIds.map((packageId) => {
                // find the package's installation and the release it runs or pins
                const row = rows.find((each) => each.packageId === packageId);
                const pinned = row?.source.kind === "release" ? row.source.version : undefined;
                const running =
                    row === undefined ? null : (Installation.revision(row) ?? row.desired);

                // take the distribution's release for a distribution package
                const isDistributed = row === undefined || row.source.kind === "distribution";
                const distributed = isDistributed
                    ? this.machine.distribution.release(packageId)?.package.version
                    : undefined;
                const release =
                    revisions.find((each) => each.id === running?.id)?.release ??
                    pinned ??
                    distributed;

                return [packageId, release ?? null];
            }),
        );
    }

    /** Read the build a package's installation runs, else its linked or selected release. */
    async reader(
        snapshot: Pick<Snapshot, "read">,
        scope: Identifier<"space">,
        packageId: PackageId,
        installationId: Identifier<"installation"> | undefined,
    ): Promise<BuildReader | undefined> {
        // read the package's installations in the scope, refusing several unless one is named
        const installed = await snapshot.read(installation.table).findMany({
            where: {
                scope,
                packageId,
                ...(installationId === undefined ? {} : { id: installationId }),
            },
        });
        const [found] = installed;
        const linked = this.machine.distribution.builtins.get(packageId);
        const target = found === undefined ? undefined : new InstallationTarget(found, this);
        if (installed.length > 1) {
            throw InstallationError.of(
                "TARGET_BLOCKED",
                "cannot pick an installation: several installations in this space follow builds of this package",
            );
        }
        // answer none for a package the space neither installs nor links
        else if (installed.length === 0 && linked === undefined) {
            return undefined;
        }
        // read the release the machine carries for one following the distribution
        else if (target?.isDistribution === true) {
            return this.root(packageId, this.machine.require(packageId).image);
        }
        // read the revision's build
        else if (found !== undefined && found.desired !== null) {
            return InstallationRevision.reader(snapshot, found.desired.id, packageId, this);
        }
        // read the release the machine links, which runs until a revision replaces it
        else if (linked !== undefined) {
            return this.root(packageId, linked.image);
        }
        // resolve a planned installation's release or channel, none while it is unpublished
        else if (
            target !== undefined &&
            (target.row.source.kind === "release" || target.row.source.kind === "channel")
        ) {
            const selected = await (await target.resolve(snapshot))?.release(snapshot);

            return selected === undefined ? undefined : this.root(packageId, selected.image);
        }

        // refuse an installation following nothing yet
        throw InstallationError.of(
            "INSTALLATION_NOT_FOUND",
            "installation in this space following a build of this package not found",
        );
    }

    /** Resolve an installation's value of each space setting its build declares, by setting key. */
    async settings(
        connection: DatabaseConnection,
        reader: BuildReader,
        installationId: Identifier<"installation">,
    ): Promise<Record<string, JsonValue>> {
        // resolve each space setting the build declares for the installation
        const target = { scope: this.id, installation: installationId };
        const declared = await Setting.list(reader);
        const placed = declared.filter((each) => each.definition.scope === "space");
        const resolved = await Promise.all(
            placed.map(async (each): Promise<[string, JsonValue]> => [
                DeclarationReference.key(each.reference),
                schema
                    .json()
                    .parse(await SettingValue.resolve(connection.snapshot(), each, target)),
            ]),
        );

        return Object.fromEntries(resolved);
    }

    /** Report whether an image is pulled for what the space's machine runs. */
    async isPulled(image: Digest): Promise<boolean> {
        const root = { kind: "image", digest: image } as const;

        return (await this.builds.storeOf(root, this.machine.targets)) !== undefined;
    }

    /** Report whether the machine has an image and all its bundles. */
    async #isComplete(image: Digest): Promise<boolean> {
        // take a pulled image whose bundles for the machine's targets lack nothing
        const { builds, targets } = this.machine;
        if (!(await this.isPulled(image))) {
            return false;
        }
        const lacking = await Promise.all(
            BuildBundle.runtimes(targets).map(async (runtime) =>
                (await builds.bundle(image, runtime)).missing(builds),
            ),
        );

        return lacking.every((missing) => missing.length === 0);
    }

    /** Pull an image with the builds it loads into the machine's builds once. */
    pull(packageId: PackageId, image: Digest): Promise<BuildImage> {
        // take an image pulled or pulling already
        const known = this.#pulled.get(image);
        if (known !== undefined) {
            return known;
        }

        // pull it once, forgetting a failed pull
        const pulling = this.#pull(packageId, image);
        this.#pulled.set(image, pulling);
        pulling.catch(() => this.#pulled.delete(image));

        return pulling;
    }

    /** Pull a published image from its forge, or the space's own image from the space's builds. */
    async #pull(packageId: PackageId, image: Digest): Promise<BuildImage> {
        // find the store with the machine's builds of the image
        const { builds, targets } = this.machine;
        const root = { kind: "image", digest: image } as const;
        const keeper = await this.builds.storeOf(root, targets);

        // pull a published image from its forge
        if (keeper === undefined) {
            await this.machine.pull(packageId, root);
        }
        // pull the space's own image from the space's builds
        else if (keeper === this.builds) {
            await builds.pull(this.builds, root, targets);
        }

        return await builds.image(image);
    }

    /** Pull an image and open its dependency builds. */
    dependencies(packageId: PackageId, image: Digest): Promise<BuildReader[]> {
        // reuse builds already opened or opening
        const known = this.#dependencies.get(image);
        if (known !== undefined) {
            return known;
        }

        // open the image's dependency builds once, and forget a failed open
        const opening = this.pull(packageId, image).then(async (pulled) => {
            const digests = Object.keys(pulled.builds).filter((digest) => digest !== pulled.root);
            const builds = await Promise.all(
                digests.map(async (digest) => await this.builds.contents(Digest.parse(digest))),
            );

            return builds.filter((each) => BuildManifest.isPackage(each.manifest));
        });
        this.#dependencies.set(image, opening);
        opening.catch(() => this.#dependencies.delete(image));

        return opening;
    }

    /** Open an image's root build, pulling a published one with the builds it loads first. */
    root(packageId: PackageId, image: Digest): Promise<BuildReader> {
        // take a root opened or opening already
        const known = this.#roots.get(image);
        if (known !== undefined) {
            return known;
        }

        // open it once, forgetting a failed open
        const opening = this.pull(packageId, image).then((pulled) =>
            this.builds.contents(pulled.root),
        );
        this.#roots.set(image, opening);
        opening.catch(() => this.#roots.delete(image));

        return opening;
    }

    /** Read a package's build: the space's own, else a published one listed from its forge. */
    async read(packageId: PackageId, manifest: Digest): Promise<BuildReader> {
        // read the space's own build
        if (await this.builds.contains(manifest)) {
            return await this.builds.contents(manifest);
        }

        // list a published build's manifest once
        if ((await this.machine.builds.find(manifest)) === undefined) {
            await this.machine.pull(packageId, { kind: "manifest", digest: manifest }, []);
        }

        return await this.builds.contents(manifest);
    }

    /** Map an image's imports for a runtime once. */
    imports(image: Digest, runtime: packageRuntime.Runtime, base: string): Promise<ImportMap> {
        // map each image once per runtime and base, forgetting a failed map
        const key = `${image} ${runtime} ${base}`;
        const known = this.#maps.get(key);
        if (known !== undefined) {
            return known;
        }
        const mapping = (async () => {
            // link the image's builtins, as its tree does
            const hosted = await this.builds.host(await this.builds.image(image));

            return await BuildImage.imports(hosted, runtime, base, (digest) =>
                this.builds.contents(digest),
            );
        })();
        this.#maps.set(key, mapping);
        mapping.catch(() => this.#maps.delete(key));

        return mapping;
    }

    /** Report an installation serving nothing, once per failure. */
    #reportFailed(
        row: Pick<Installation, "id" | "name">,
        description:
            | "its build did not open"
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
            new Error(`installation '${name}' serves nothing: ${description}`, { cause: error }),
            { isEscaped: true },
        );
    }

    /** Read the space's role on this machine. */
    async role(): Promise<SpaceRole> {
        // read the space's placement and whether its rows here are stale
        const placed = await this.machine.directory.snapshot
            .read(accountObject.placement.table)
            .findFirst({ where: { space: { id: this.id } } });
        const isStale =
            placed !== undefined &&
            (await SpaceTransfer.isStale(this.database, this.id, this.machine.id, placed.epoch));

        // decide the role of a placed space
        if (placed?.machine.id === this.machine.id) {
            return "primary";
        } else if (placed?.target?.id === this.machine.id && !isStale) {
            return "standby";
        } else if (placed !== undefined) {
            return "leaving";
        }

        // refuse a space not placed yet, and leave once its row is deleted or removed
        const snapshot = this.database.snapshot();
        const [row] = await snapshot
            .read(accountObject.space.table)
            .findMany({ where: { id: this.id } });
        const [served] = await Scope.read(snapshot, [this.id]);
        if (row === undefined && served === undefined) {
            throw MachineError.of(
                "SPACE_UNAVAILABLE",
                `'${this.id}' is unavailable: not placed yet`,
                {
                    retryAfter: SPACE_RETRY_MILLISECONDS,
                },
            );
        } else if (row !== undefined && row.deletedAt === null) {
            throw new TypeError(
                `space '${this.id}' has no placement in the directory, but its row is live`,
            );
        }

        return "leaving";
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

                // destroy each resource this machine provisioned apart from the main database
                const providers = new ProviderIndex(
                    this.machine.id,
                    spaceProviders(this, start),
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

                // clear its blobs and builds, and forget its keys
                await this.volume.blobs.clear();
                await this.builds.clear();
                await this.keystore.forget(this.database, this.id);

                // close and delete the volume
                await this.volume.close();
                this.health.set("stopped", "the space closed");
                await this.machine.storage.delete(this.id);
            },
        );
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
    remote(connections: DisposableStack): ObjectRemote {
        // connect to the account store as the machine, and once per signer, closing them with the start
        const machine = this.#accounts(connections, this.machine.authorize(accountPackage.id));
        const signers = new Map<string, ObjectConnection>();
        const connect = (key: string, credential: () => Promise<Credential> | Credential) => {
            // reuse the key's connection, else open one
            const connection =
                signers.get(key) ??
                this.#accounts(connections, async (request) =>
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
                const { mutations, writerId, signer } = push;
                const sender = signer === undefined ? machine : signed(signer.subject);

                return sender.push(
                    home,
                    { mutations, chain: [], ...(writerId === undefined ? {} : { writerId }) },
                    signal,
                );
            },
            apply: (subscription, pages, signer) =>
                // publish the space's rows as the space, or as their signer
                signed(signer?.subject).apply(subscription, pages),
            call: async (scope, call, signer) =>
                // ask the universe as the machine, and for the space as the query's signer
                (signer === undefined ? machine : await caller(signer, call)).call(scope, call),
            broadcast: (scope, object, event, signer) =>
                // send as the machine, or as the event's signer
                (signer === undefined ? machine : signed(signer.subject)).broadcast(
                    scope,
                    object,
                    event,
                ),
            // open the machine's and the signers' sockets anew
            reconnect: async () => {
                for (const connection of [machine, ...signers.values()]) {
                    await connection.reconnect();
                }
            },
            // describe the account store as the machine
            describe: (signal) => machine.describe(signal),
            declarations: (digest, kind, signal) => machine.declarations(digest, kind, signal),
            types: (types, signal) => machine.types(types, signal),
        };
    }
    /** Connect to the universe's account store, signing each request. */
    #accounts(
        connections: DisposableStack,
        authorize: (request: Request) => Promise<Request>,
    ): ObjectConnection {
        // open the connection, closing it with the start
        const connection = ObjectConnection.open({
            url: ObjectConnection.url(PackageMount.url(this.universe.origin, accountPackage.id)),
            authorize,
            environment: this.machine.environment,
        });
        connections.defer(() => connection.close("the space stopped"));

        return connection;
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
        const remote = start.connections.use(new PartitionRemote(this, start, scope));
        start.remotes.set(scope, remote);

        return remote;
    }

    /** Act for a caller's person or delegate under a grant they consented to, refusing others. */
    onBehalfOf(caller: Caller, requested: GrantDetail): Credential {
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

        // key the person, their actors and grants, and the request
        const { subject, actors, grants } = signer;
        const key = JSON.stringify([
            Subject.key(subject),
            actors.map((actor) => Subject.key(actor)),
            grants.map((grant) => grant.id),
            requested,
        ]);

        // exchange as the last grant's actor, or else as the space
        const acting =
            grants.length === 0
                ? this.principal
                : present(actors[grants.length - 1], "the actor of the last grant");
        const caller = this.#subject({ ...Caller.of(subject), actors, grants });

        return { key, credential: this.identityOf(acting).onBehalfOf(caller, requested) };
    }

    /** Find the object a value names in the space: by identifier, live key, or former key. */
    async find(type: ObjectTypeReference, value: string): Promise<ObjectReference | undefined> {
        // find it in the space's current store
        const store = await this.#current().store.promise;

        return await store.find(type, value);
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
    async follower(subject: Subject): Promise<Credential> {
        // follow as a person under their follow grant
        if (principal.user.is(subject)) {
            const prompt = this.#prompt(accountObject.user, "follow", subject.id);

            return this.onBehalfOf(Caller.of(subject), await this.requested([prompt]));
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
        return {
            entry: {
                permission: type.permission(name),
                ...(objectId === undefined ? {} : { objectId }),
            },
            within: type.within,
            description: ObjectDescription.describe(ObjectDescription.of(type), name),
        };
    }

    /** Describe the grant the space asks a person for. */
    async requested(permissions: readonly PermissionPrompt[]): Promise<GrantDetail> {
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

    /** Serve each installation main applied: a trusted one in the store, another in its isolate. */
    async #servers(
        installed: readonly InstallationBuild[],
        start: SpaceStart,
    ): Promise<{
        readonly servers: readonly PackageServer[];
        readonly isolates: readonly Isolate[];
        readonly serving: ReadonlyMap<Identifier<"installation">, Serving>;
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
                const kept = earlier.get(present(keys[index], "the installation's key"));
                const isTrusted = this.machine.distribution.images.has(image);
                if (kept !== undefined) {
                    return kept.load;
                } else if (!isTrusted) {
                    return { kind: "isolate" } as const;
                }
                try {
                    const server = await this.machine.scope.span(
                        "destack.space.serve.import",
                        new InstallationTarget(row, this).attributes,
                        () => this.machine.server(image),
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

        // serve each installation in the store or in its isolate in parallel, keeping the earlier ones
        const started = await Promise.all(
            installed.map(async (entry, index) => {
                // reuse an earlier run and its connections, starting a failed or new one again with its own
                const key = present(keys[index], "the installation's key");
                const load = present(
                    loaded[index],
                    `the load of installation ${entry.installation.id}`,
                );
                const earlierRun = earlier.get(key);
                const kept = earlierRun?.outcome;
                const isKept = kept !== undefined && kept.kind !== "failed";
                const connections =
                    isKept && earlierRun !== undefined
                        ? earlierRun.connections
                        : start.connections.use(new DisposableStack());
                const outcome =
                    isKept && kept !== undefined
                        ? kept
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
            }),
        );

        // collect the started servers and isolates in installation order
        const runs = new Map<string, InstallationRun>();
        const servers: PackageServer[] = [];
        const isolates: Isolate[] = [];
        const serving = new Map<Identifier<"installation">, Serving>();
        for (const { entry, key, connections, load, outcome } of started) {
            runs.set(key, { installationId: entry.installation.id, connections, load, outcome });

            // serve each installation in its store or its isolate, else record why it failed
            const { id: installationId } = entry.installation;
            if (outcome.kind === "failed") {
                serving.set(installationId, {
                    reason: outcome.reason,
                    message: Failure.of(outcome.error).message,
                });
            } else if (outcome.kind === "server") {
                servers.push(outcome.server);
                serving.set(installationId, { revisionId: entry.revisionId });
                this.#failed.delete(installationId);
            } else {
                isolates.push(outcome.isolate);
                serving.set(installationId, { revisionId: entry.revisionId });
                this.#failed.delete(installationId);
            }
        }
        // close the connections of the runs no longer kept
        for (const [key, run] of earlier) {
            if (runs.get(key)?.connections !== run.connections) {
                run.connections.dispose();
            }
        }
        this.#runs = { start, runs };

        return { servers, isolates, serving };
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
                await this.#reconcileSpace(store, binder, reconciliation);
            },
        };
    }

    /** Report whether this start serves the space as its primary, refusing before it serves. */
    get isPrimary(): boolean {
        return this.#current().role === "primary";
    }

    /** Converge the space in one ordered pass, or restart one serving moved partitions. */
    async #reconcileSpace(
        store: ObjectStore,
        binder: Binder,
        reconciliation: Reconciliation,
    ): Promise<void> {
        // read the account and approval threshold from the space's row once
        const start = this.#current();
        const [row] = await this.database
            .select({
                account: accountObject.space.table.scope,
                approval: accountObject.space.table.approval,
            })
            .from(accountObject.space.table)
            .where(eq(accountObject.space.table.id, this.id));
        const partitions = row === undefined ? start.partitions : this.partitions(row.account);

        // request the reload without awaiting it: reload awaits this start's controllers stopping, this one among them
        if (canonicalize(partitions) !== canonicalize(start.partitions)) {
            this.#restart(start, "its partitions moved").catch(reportError);

            return;
        }

        // plan and resolve all installations to fixed point before specifying resources, sharing each snapshot
        let transientError: Error | undefined;
        let state = await InstallationController.readState(store, this.id);
        for (let pass = 0; pass < 16; pass += 1) {
            const planned = await InstallationController.planAll(
                this,
                store,
                binder,
                reconciliation,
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

        // specify every changed resource of the space in one batch, reusing the loaded installations
        await binder.specifyAll(store, this.id, {
            ...(row === undefined ? {} : { approval: row.approval }),
            installed: state.rows,
            revisions: state.revisions,
        });

        // deploy every ready installation before updating the object store
        const deployed = await InstallationController.deployAll(
            this,
            store,
            binder,
            reconciliation,
            state,
        );
        transientError ??= deployed.error;

        // apply the converged installations to the object store once when the served set may have moved
        const serveKey = Space.#serveKeyOf(deployed.rows, deployed.main);
        if (this.#servedState?.start !== start || this.#servedState.key !== serveKey) {
            await this.#reconcile(reconciliation.signal);
            this.#servedState = { start, key: await this.#serveStateKey() };
        }

        // rethrow any transient failure after healthy installations converged so the loop retries
        if (transientError !== undefined) {
            throw transientError;
        }
    }

    /** Build a compact key of this space's installations to skip redundant store serves. */
    async #serveStateKey(): Promise<string> {
        // read this space's installations and main database applied states
        const snapshot = this.database.snapshot();
        const rows = await snapshot
            .read(installation.table)
            .findMany({ where: { scope: this.id } });
        const main = await Database.mainMaybe(snapshot, this.id);

        return Space.#serveKeyOf(rows, main);
    }

    /** Format a compact key from already-loaded installations and main database rows. */
    static #serveKeyOf(rows: readonly Installation[], main: Database | undefined): string {
        const mainKey = main === undefined ? "" : `${main.id}:${main.appliedStates.join(",")}`;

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
    async #serveInstalled(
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
        // load the set's servers, reusing this start's, and hand them to the store once the served set changes
        const start = this.#current();
        const store = await start.store.promise;
        const before = this.#runs?.start === start ? this.#serving() : undefined;

        // wait for the store, as installations read settings along its chain
        await store.ready(signal);
        const { scope } = this.machine;
        const { servers, isolates, serving } = await scope.span(
            "destack.space.serve.load",
            {},
            () => this.#servers(installed, start),
        );
        const after = this.#serving();
        if (before === undefined || before.symmetricDifference(after).size > 0) {
            await scope.span("destack.space.serve.apply", {}, async () => {
                start.context.serve(store.apply(this.#storeServers(servers), isolates));
            });
        }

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

        // record what the start serves of each installation, the ones its store leaves out with why
        const left = [
            ...store.refused.map((each) => ({ ...each, reason: "Refused" as const })),
            ...store.waiting.map((each) => ({ ...each, reason: "WaitingForTypes" as const })),
        ];
        const outcomes = new Map(serving);
        for (const each of left) {
            outcomes.set(each.installation, { reason: each.reason, message: each.error.message });
        }

        // fail an installation whose build refused to open
        for (const [id, error] of failed) {
            if (!outcomes.has(id)) {
                const row = present(
                    rows.find((each) => each.id === id),
                    `the installation ${id}`,
                );
                this.#reportFailed(row, "its build did not open", error);
                outcomes.set(id, { reason: "LoadFailed", message: Failure.of(error).message });
            }
        }
        const refusals = Installation.refusals(followed, outcomes);
        const recorded = await scope.span("destack.space.serve.record", {}, () =>
            Installation.serve(store, this.id, followed, outcomes, signal),
        );

        // report each refusal of the store it recorded, a failed load or start being reported where it failed
        const telemetry = TelemetryScope.of(
            import.meta.destack.package,
            this.machine.environment.telemetry,
        );
        for (const each of store.refused) {
            const refusal = refusals.get(each.installation);
            if (refusal !== undefined) {
                telemetry.captureException(refusal, { isEscaped: true });
            }
        }

        // read the mounts the set declares
        start.mounts = Space.#mounts(installed);

        return recorded;
    }

    /** List the keys of the installations this start serves. */
    #serving(): Set<string> {
        const runs = this.#runs?.runs ?? new Map<string, InstallationRun>();

        return new Set(
            [...runs].flatMap(([key, run]) => (run.outcome.kind === "failed" ? [] : [key])),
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
        const failed = new Map<Identifier<"installation">, unknown>();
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
                    const image = new InstallationTarget(installed, this).image(Build.image(built));
                    const reader =
                        image === undefined
                            ? undefined
                            : await open(installed.packageId, image).catch((error: unknown) => {
                                  // fail this installation alone on a refusal
                                  if (!Failure.isRefusal(error)) {
                                      throw error;
                                  }
                                  failed.set(installed.id, error);

                                  return undefined;
                              });
                    if (image === undefined || reader === undefined) {
                        return [];
                    }

                    return [
                        [
                            revision.id,
                            {
                                image,
                                declarations: await this.machine
                                    .image(image)
                                    .declarations(async () => reader),
                            },
                        ] as const,
                    ];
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
        const installed = served.flat().flatMap(({ installation: entry, revisionId }) => {
            // read the served revision's build and declarations, leaving out one whose build is absent
            const opened = declared.get(revisionId);
            if (opened === undefined) {
                return [];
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

            return hasBindings ? [{ installation: entry, revisionId, image, declarations }] : [];
        });

        return { rows: installations, installed, failed };
    }

    /** Key an installation's server by its installation, revision and image. */
    static #key(
        installationId: Identifier<"installation">,
        revisionId: Identifier<"installation-revision">,
        image: Digest,
    ): string {
        return `${installationId}@${revisionId}@${image}`;
    }

    /** Serve one installation: a loaded server in the store, else its hooks in an isolate. */
    async #serve(
        { installation: row, revisionId, image, declarations }: InstallationBuild,
        load: InstallationRun["load"],
        run: {
            readonly signal: AbortSignal;
            readonly trusted: readonly PackageImplementation[];
            readonly connections: DisposableStack;
            readonly context: WorkloadContext;
        },
    ): Promise<InstallationRun["outcome"]> {
        // serve a loaded server in the store, activated once its revision and any lent grant exist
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
                this.#context(row, image, resources, caller, connections),
            );
            const requested = PackageDescription.grants(stored.package, "install").space ?? {};
            const isLent = Object.entries(requested).some(
                ([scope, each]) => scope !== "space" && each.length > 0,
            );
            const activation = (stopped: AbortSignal) =>
                this.#activate(row, revisionId, isLent, AbortSignal.any([signal, stopped]));

            // start its views in the store's process on first render, on the store's memory databases
            const views = this.#startViews(image, context, run.context);

            const server = { ...context, activation };

            return {
                kind: "server",
                server: { kind: "installation", implementation: stored, server },
                views,
            };
        }
        // read another package's bundles for the machine's targets, then run its hooks in its isolate
        else {
            await Promise.all(
                BuildBundle.runtimes(this.machine.targets).map((runtime) =>
                    this.machine.bundle(image, runtime),
                ),
            );
            const caller = this.#callerOnce(row, { resources: {} }, bindings);
            const context = await this.#context(
                row,
                image,
                new ResourceContext(),
                caller,
                connections,
            );

            // start a trusted package's views in the store's process on first render, as a server's
            const views =
                load.kind === "host" ? this.#startViews(image, context, run.context) : undefined;

            return { kind: "isolate", isolate: this.#isolate(row, context, declarations), views };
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
                    const workload = await this.machine.views(image);

                    // render as visitors confined to reads, at every scope through its primary
                    const signer = principal.installation.reference(
                        server.scope,
                        server.installation,
                    );
                    const rendering = {
                        ...server,
                        connectAs: (subject: ExchangeSubject) =>
                            this.#connectAs(server.scope, signer, subject, {
                                access: "read",
                            }),
                    };

                    return workload === undefined
                        ? undefined
                        : (await workload.start({ ...context, server: rendering })).view;
                });
                started.catch(() => {
                    started = undefined;
                });
            }

            return started;
        };
    }

    /** Activate an installation once it applied its revision and has any grant it borrows by. */
    async #activate(
        target: Installation,
        revisionId: Identifier<"installation-revision">,
        isLent: boolean,
        signal: AbortSignal,
    ): Promise<void> {
        // wait for both, leaving the wait once the start stops
        await this.#applied(target, revisionId, isLent, signal).catch((error: unknown) => {
            if (!signal.aborted) {
                throw error;
            }
        });
    }

    /** Wait until an installation applied a revision and the grant it borrows by arrived. */
    async #applied(
        target: Installation,
        revisionId: Identifier<"installation-revision">,
        isLent: boolean,
        signal: AbortSignal,
    ): Promise<void> {
        // wait for the applied revision and for the replica of the grant its space lends it
        const parties = {
            delegator: principal.space.reference(Scope.universe.id, target.scope),
            delegate: principal.installation.reference(target.scope, target.id),
        };
        const tables = isLent ? [installation.table, accessGrant] : [installation.table];
        await this.database.log.waitUntil(
            async () => {
                // read the installation's applied revision and the grant it borrows by
                const snapshot = this.database.snapshot();
                const [row] = await snapshot
                    .read(installation.table)
                    .findMany({ where: { id: target.id } });
                const isApplied =
                    row !== undefined && Installation.revision(row)?.id === revisionId;
                const isGranted =
                    !isLent ||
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
        trusted: readonly PackageImplementation[],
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
        trusted: readonly PackageImplementation[],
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
        const provider = [...this.volume.providers, ...StoreProvider.of(trusted)].find((each) =>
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
            return this.#connect(row, declaration, provider, target, this.volume.connectors);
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
                    Exchange.ask(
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
        const provided = this.volume.providers.filter(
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

    /** Connect to a scope's primary as a visitor, and to its homes the same way. */
    #connectAs(
        scope: string,
        acting: Subject,
        visitor: ExchangeSubject,
        confinement: Pick<ExchangeTarget, "access">,
    ): ObjectConnection {
        const host = present(this.machine.hibernation, "the machine's sockets");

        return ObjectConnection.open({
            scope,
            url: ObjectConnection.url(`${STACK_ORIGIN}${ScopePath.of(scope)}`),
            homes: (home) => this.#connectAs(home, acting, visitor, confinement),
            websocket: (url, protocols) =>
                host.open(
                    async (upgrade) => {
                        // forward the upgrade to the scope's primary, confined to the scope, as the visitor
                        const gateway = await this.#current().gateway.promise;
                        const primary = await gateway.primary(scope, acting, visitor, confinement);

                        return await primary.forward(upgrade, new URL(upgrade.url));
                    },
                    WebSocketUpgrade.to(url, protocols),
                ),
            environment: this.machine.environment,
        });
    }

    /** Describe an installation to its code serving in the store, calling the platform as it. */
    async #context(
        row: Installation,
        image: Digest,
        resources: ResourceContext,
        caller: () => Promise<EgressCaller>,
        connections: DisposableStack,
    ): Promise<ServerContext> {
        // connect to the space's stack store in process as the installation, through the machine's sockets
        const { machine } = this;
        const host = present(machine.hibernation, "the machine's sockets");
        const { id } = row;
        const scope = Installation.space(row);
        const signer = principal.installation.reference(scope, id);
        const stack = ObjectConnection.open({
            scope,
            url: ObjectConnection.url(STACK_ORIGIN),
            websocket: (url, protocols) =>
                host.open(
                    (upgrade) =>
                        this.call(installationPackage.id, upgrade, async () =>
                            this.identityOf(signer).authentication(installationPackage.id, scope),
                        ),
                    WebSocketUpgrade.to(url, protocols),
                ),
            environment: machine.environment,
        });
        connections.defer(() => stack.close("the space stopped"));
        const at = (address: string) => ({
            url: Egress.url(EGRESS_ORIGIN, address),
            fetch: async (request: Request) => this.#egress(await caller(), request),
            authorize: async (request: Request) =>
                (await this.#current().gateway.promise).authorize(await caller(), request),
        });
        const peers = new Map<string, ObjectConnection>();

        // describe its build and package, settings, keys rooted in its space's identity, replicas and peers
        const reader = await this.root(row.packageId, image);
        const description = await machine.scope.span(
            "destack.space.serve.context.describe",
            {},
            () => PackageDescription.of(reader),
        );
        const identity = present(
            await machine.scope.span("destack.space.serve.context.keys", {}, () =>
                this.keystore.deriver(this.database, scope),
            ),
            `the keys of ${scope}, which this machine keeps`,
        );

        // serve below the installation's mount at this machine's origin, on the network its sandbox lists
        const named = row;
        const network = this.#network(named.name, Installation.sandbox(description));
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
            layer: this.machine.builds.layer,
            settings: await machine.scope.span("destack.space.serve.context.settings", {}, () =>
                this.settings(this.database, reader, id),
            ),
            remote: stack,
            // TODO #Cleanup: reach the space's own scope through its primary too, as Space.#connectAs does for homes
            connectAs: (subject) =>
                ObjectConnection.open({
                    scope,
                    url: ObjectConnection.url(STACK_ORIGIN),
                    homes: (home) => this.#connectAs(home, signer, subject, {}),
                    websocket: (url, protocols) =>
                        host.open(
                            (upgrade) =>
                                this.call(installationPackage.id, upgrade, async () =>
                                    (await this.#current().gateway.promise).vouch(signer, subject, {
                                        audience: installationPackage.id,
                                        scope,
                                    }),
                                ),
                            WebSocketUpgrade.to(url, protocols),
                        ),
                    environment: machine.environment,
                }),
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
                    websocket: (url, protocols) =>
                        host.open(at(address).fetch, WebSocketUpgrade.to(url, protocols)),
                    environment: machine.environment,
                });
                peers.set(key, connection);
                connections.defer(() => connection.close("the space stopped"));

                return connection;
            },
            at,
        };
    }

    /** Build the network an in-process installation reaches: the hosts its sandbox lists. */
    #network(name: string, sandbox: Sandbox): Network {
        const { network } = this.machine.environment;
        const allow = (address: SocketAddress) => {
            // refuse a Unix socket and a host the sandbox does not list, else read whether a wildcard matched it
            const matched = "unix" in address ? undefined : Sandbox.match(sandbox, address);
            if (matched === undefined) {
                const target =
                    "unix" in address ? address.unix : `${address.hostname}:${address.port}`;
                throw InstallationError.of(
                    "NETWORK_DENIED",
                    `network access to '${target}' is forbidden: undeclared by installation '${name}'`,
                );
            }

            return matched === "wildcard";
        };

        return {
            origin: network.origin,
            fetch: async (request, options) => {
                // send each hop unfollowed, a wildcard's host on public addresses alone
                let sent = request;
                for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
                    const isPublicOnly = allow(HostAddress.of(new URL(sent.url)));
                    const response = await network.fetch(
                        new Request(sent, { redirect: "manual" }),
                        {
                            ...options,
                            isPublicOnly,
                        },
                    );

                    // answer a response that is no redirect, or that the request takes as it is
                    const location = response.headers.get("location");
                    if (
                        !REDIRECT_STATUSES.has(response.status) ||
                        location === null ||
                        sent.redirect === "manual"
                    ) {
                        return response;
                    }

                    // follow the redirect as the Fetch standard does
                    await response.body?.cancel();
                    sent = Space.#redirected(sent, response.status, location);
                }

                throw InstallationError.of(
                    "REDIRECT_EXHAUSTED",
                    `redirect chain of '${request.url}' exceeds ${MAX_REDIRECTS} redirects`,
                );
            },
            connect: (address, options) => {
                const isPublicOnly = allow(address);

                return network.connect(address, { ...options, isPublicOnly });
            },
            websocket: (url, protocols) => {
                // open a WebSocket to a listed name alone, which a wildcard's public check cannot cover
                const address = HostAddress.of(new URL(url));
                if (allow(address)) {
                    throw InstallationError.of(
                        "NETWORK_DENIED",
                        `WebSocket to '${address.hostname}' is forbidden: not listed by installation '${name}'`,
                    );
                }

                return network.websocket(url, protocols);
            },
            forward: (_upgrade, url) => {
                throw InstallationError.of(
                    "NETWORK_DENIED",
                    `forwarded WebSocket to '${new URL(url).hostname}' is forbidden: opens with a client's headers, for installation '${name}'`,
                );
            },
            resolve: async (hostname) => {
                throw InstallationError.of(
                    "NETWORK_DENIED",
                    `name resolution of '${hostname}' is forbidden: fetches and connections only for installation '${name}'`,
                );
            },
            online: (signal) => network.online(signal),
        };
    }

    /** Read the request a redirect sends next, as the Fetch standard follows one. */
    static #redirected(sent: Request, status: number, location: string): Request {
        // refuse a redirect the request refuses, and one replaying a body already sent
        const isGet =
            status === 303 || ((status === 301 || status === 302) && sent.method === "POST");
        if (sent.redirect === "error") {
            throw InstallationError.of(
                "REDIRECT_BLOCKED",
                `cannot follow the redirect of '${sent.url}': the request refuses redirects`,
            );
        } else if (!isGet && sent.body !== null) {
            throw InstallationError.of(
                "REDIRECT_BLOCKED",
                `cannot follow the ${status} redirect of '${sent.url}': it would send the body again`,
            );
        }

        // drop the body's headers with a GET, and the credentials toward another origin
        const url = new URL(location, sent.url);
        const headers = new Headers(sent.headers);
        if (isGet) {
            BODY_HEADERS.forEach((header) => headers.delete(header));
        }
        if (url.origin !== new URL(sent.url).origin) {
            CREDENTIAL_HEADERS.forEach((header) => headers.delete(header));
        }

        return new Request(url.href, {
            method: isGet && sent.method !== "HEAD" ? "GET" : sent.method,
            headers,
            signal: sent.signal,
            redirect: sent.redirect,
        });
    }

    /** List the partitions the space serves in an account: itself, and the account at its home. */
    partitions(account: string | undefined): readonly string[] {
        return account !== undefined && accountObject.Account.home(account) === this.id
            ? [this.id, account]
            : [this.id];
    }

    /** Require a token bound to one of the partitions the space serves, or to none. */
    requirePartition(verified: Authentication): void {
        const { scope } = verified.credential;
        if (scope !== undefined && !this.#current().partitions.includes(scope)) {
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

    /** Declare the projection instantiating the space once placed here. */
    placement(store: ObjectStore, main: ReturnType<typeof defineDatabase>): Projection {
        const here = { id: this.id };

        return {
            name: "destack.space.place",
            key: "id",
            result: "process",
            all: [{ table: accountObject.space.table, column: "id", where: here }],
            reads: [
                // take the space's row and its placement
                {
                    table: accountObject.space.table,
                    where: here,
                    fields: ["scope", "deletedAt"],
                },
                {
                    table: accountObject.placement.table,
                    fields: ["machineId"],
                    on: { id: "spaceId" },
                },
                // take the space again once its account's scope and hostnames arrive, which its routes require
                { table: Scope.table, where: { type: "account" }, fields: [], isListing: true },
                { table: accountObject.hostname.table, fields: ["name"], isListing: true },
            ],
            project: async (key) => this.#place(key, store, main),
        };
    }

    /** Declare the projection assigning the space's work to the other machines doing it. */
    assignment(remote: ObjectRemote): Projection {
        return {
            name: "destack.space.assign",
            key: "id",
            result: "process",
            all: [{ table: accountObject.space.table, column: "id" }],
            reads: [
                // take a placement's space, and the space of an assignment's placement
                {
                    table: accountObject.placement.table,
                    fields: ["machineId", "epoch"],
                    on: { id: "spaceId" },
                },
                {
                    table: accountObject.assignment.table,
                    fields: ["machineId"],
                    path: [ASSIGNMENT_PLACEMENT],
                    on: { id: "spaceId" },
                },
                // take the space of a placed compile or a deployment
                {
                    table: BUILD_COMPILE.workflow.step.table,
                    fields: ["runnerId", "completedAt"],
                    on: { id: "scope" },
                },
                { table: deployment.table, fields: ["status", "machineId"], on: { id: "scope" } },
                // take the space of an installation selecting a machine's checkout
                {
                    table: installation.table,
                    fields: ["machineId", "deletedAt"],
                    on: { id: "scope" },
                },
            ],
            project: async (key) => this.#assign(key, remote),
        };
    }

    /** Place the space here: instantiate it once its parent's scope arrived. */
    async #place(
        key: string,
        store: ObjectStore,
        main: ReturnType<typeof defineDatabase>,
    ): Promise<void> {
        // leave a space not placed here, a deleting one, and one whose row or parent scope has not arrived
        const spaceId = accountObject.space.identifier(key);
        const [placed] = await this.database
            .select({ instantiated: Scope.table.scope, parent: accountObject.space.table.scope })
            .from(accountObject.placement.table)
            .innerJoin(
                accountObject.space.table,
                eq(accountObject.space.table.id, accountObject.placement.table.spaceId),
            )
            .leftJoin(Scope.table, eq(Scope.table.scope, accountObject.space.table.id))
            .where(
                and(
                    eq(accountObject.placement.table.spaceId, spaceId),
                    eq(accountObject.placement.table.machineId, this.machine.id),
                    isNull(accountObject.space.table.deletedAt),
                ),
            );
        if (placed === undefined) {
            return;
        }

        // leave an instantiated space, and one whose parent's scope has not arrived
        if (placed.instantiated !== null) {
            return;
        }

        // read the parent's ancestors, leaving a space whose parent's scope has not arrived
        const [parent] = await this.database
            .select({ ancestors: Scope.table.ancestors })
            .from(Scope.table)
            .where(eq(Scope.table.scope, placed.parent));
        if (parent === undefined) {
            return;
        }

        // instantiate it below its parent's ancestors
        await this.#instantiate(store, main, spaceId, [placed.parent, ...parent.ancestors]);
    }

    /** Instantiate a placed space in one transaction: its scope, main database and Home. */
    async #instantiate(
        store: ObjectStore,
        main: ReturnType<typeof defineDatabase>,
        spaceId: Identifier<"space">,
        ancestors: readonly string[],
    ): Promise<void> {
        await this.database.commit(async (transaction) => {
            // receive its scope, create its main database and install its Home
            await this.#receive(store, spaceId, ancestors, transaction);
            await this.#createMain(store, main, spaceId, transaction);
            await this.#installHome(store, spaceId, transaction);
        });
    }

    /** Receive a placed space at its primary below its ancestors. */
    async #receive(
        store: ObjectStore,
        spaceId: Identifier<"space">,
        ancestors: readonly string[],
        transaction: Transaction,
    ): Promise<void> {
        // read the account the space lives in
        const [row] = await transaction
            .view()
            .read(accountObject.space.table)
            .findMany({ where: { id: spaceId } });
        const replicated = present(row, `the row of ${spaceId}`);
        const now = store.clock.now();
        // record its scope here, its primary
        const scope = accountObject.space.reference(replicated.scope, spaceId);
        const authorization = new Authorization(
            store.authorizer,
            transaction,
            () => AccessContext.of(Caller.of(store.principal), now),
            store.environment,
            { within: async () => [] },
        );
        await authorization.receive(scope, ancestors);
    }

    /** Create a space's main database in its own storage. */
    async #createMain(
        store: ObjectStore,
        main: ReturnType<typeof defineDatabase>,
        spaceId: Identifier<"space">,
        transaction: Transaction,
    ): Promise<void> {
        // create the main database every space has in its own storage, as the space
        await store.mutate(
            store.as(database),
            {
                id: RequestId.create(store.environment),
                calls: [
                    database.call("create", {
                        ...database.in(spaceId),
                        owner: Subject.object(
                            principal.space.reference(Scope.universe.id, spaceId),
                        ),
                        name: MAIN_DATABASE,
                        ...main.provision({
                            placement: { provider: SPACE_PROVIDER },
                            retention: "forever",
                        }),
                    }),
                ],
            },
            { transaction, scope: spaceId },
        );
    }

    /** Install the package the space's row selects as its Home, which installs its dependencies. */
    async #installHome(
        store: ObjectStore,
        spaceId: Identifier<"space">,
        transaction: Transaction,
    ): Promise<void> {
        // read the Home the space's row selects
        const [row] = await transaction
            .view()
            .read(accountObject.space.table)
            .findMany({ where: { id: spaceId } });
        const { home } = present(row, `the row of ${spaceId}`);

        // install it under its name, as the space
        await store.mutate(
            store.as(installation),
            {
                id: RequestId.create(store.environment),
                calls: [
                    installation.call("create", {
                        ...installation.in(spaceId),
                        packageId: home.packageId,
                        source: home.source,
                        name: HOME_INSTALLATION,
                    }),
                ],
            },
            { transaction, scope: spaceId },
        );
    }

    /** Assign the machines with work in a space this machine serves and withdraw the others. */
    async #assign(key: string, remote: ObjectRemote): Promise<void> {
        // act only for a space the replicated placement places on this machine
        const spaceId = accountObject.space.identifier(key);
        const [placed] = await this.database
            .select()
            .from(accountObject.placement.table)
            .where(
                and(
                    eq(accountObject.placement.table.spaceId, spaceId),
                    eq(accountObject.placement.table.machineId, this.machine.id),
                ),
            );
        if (placed === undefined) {
            return;
        }

        // assign the other machines with active builds of their checkouts or live deployments
        const working = new Set(await this.#working(spaceId));
        working.delete(placed.machineId);
        const assigned = new Set(await this.#assigned(spaceId));
        const work = (name: "assign" | "unassign", machine: Identifier<"machine">) =>
            accountObject.placement.call(name, {
                accountId: placed.scope,
                id: placed.id,
                epoch: placed.epoch,
                machine,
            });

        // assign the new work and withdraw the ended work in one mutation
        const calls = [
            ...[...working.difference(assigned)].map((machine) => work("assign", machine)),
            ...[...assigned.difference(working)].map((machine) => work("unassign", machine)),
        ];
        if (calls.length > 0) {
            await ObjectRemote.mutate(remote, placed.scope, {
                id: RequestId.create(this.machine.environment),
                calls,
            });
        }
    }

    /** List the machines a space gave work, from the replicated assignments. */
    async #assigned(spaceId: Identifier<"space">): Promise<Identifier<"machine">[]> {
        // read the space's placement, then the machines its assignments give work
        const reader = this.database.snapshot();
        const placed = await reader
            .read(accountObject.placement.table)
            .findFirst({ where: { space: { id: spaceId } } });
        const rows =
            placed === undefined
                ? []
                : await reader
                      .read(accountObject.assignment.table)
                      .findMany({ where: { placement: { id: placed.id } } });

        return rows.map((row) => row.machine.id);
    }

    /** List the machines working in a space: its compiles' runners and deployments' machines. */
    async #working(scope: Identifier<"space">): Promise<Identifier<"machine">[]> {
        // read the open compiles' runners, the live deployments' machines and the checkouts' machines
        const steps = BUILD_COMPILE.workflow.step.table;
        const [runners, deployments, developers] = await Promise.all([
            this.database
                .select({ runnerId: steps.runnerId })
                .from(steps)
                .where(
                    and(
                        eq(steps.scope, scope),
                        isNotNull(steps.function),
                        isNull(steps.completedAt),
                    ),
                ),
            this.database
                .select({ machineId: deployment.table.machineId })
                .from(deployment.table)
                .where(
                    and(
                        eq(deployment.table.scope, scope),
                        Condition.render(Deployment.live(), deployment.table),
                        isNotNull(deployment.table.machineId),
                    ),
                ),
            this.database
                .select({ machineId: installation.table.machineId })
                .from(installation.table)
                .where(
                    and(
                        eq(installation.table.scope, scope),
                        isNotNull(installation.table.machineId),
                    ),
                ),
        ]);

        return [
            ...runners.map((row) =>
                schema.identifier("machine").parse(present(row.runnerId, "a placed step's runner")),
            ),
            ...[...deployments, ...developers].flatMap((row) =>
                row.machineId === null ? [] : [row.machineId],
            ),
        ];
    }

    /** The space's running workload. */
    get instance(): WorkloadInstance {
        return present(this.#instance, "the space's workload");
    }

    /** The host of the space's buckets, which the workload's current start opened. */
    get buckets(): CatalogueBucketHost {
        return this.#current().buckets;
    }

    /** Hand a request to one of the space's packages as a verified caller. */
    async call(packageId: PackageId, request: Request, voucher?: Voucher): Promise<Response> {
        const served = this.instance.packages.find((handle) => handle.id === packageId);
        if (served === undefined) {
            throw MachineError.of("PACKAGE_NOT_FOUND", `package '${packageId}' not found`);
        }

        return this.instance.fetch(served, request, voucher);
    }

    /** Hand the space store a socket's message or close its machine's host delivered. */
    async receive(request: Request): Promise<void> {
        // wait for a ready store, except for a close, which only ends a connection, a draining store's too
        const hibernation = present(this.#hibernation, "the space store's sockets");
        if (request.method !== "DELETE") {
            await this.instance.ready();
        }

        return hibernation.receive(request, this.instance.sockets);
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

        // serve anything else through the gateway once it serves, a primary once instantiated
        const start = this.#current();
        const gateway = await start.gateway.promise;
        if (start.role === "primary") {
            await this.#waitInstantiated(request.signal);
        }

        return gateway.serve(request, voucher);
    }

    /** Wait until the space is instantiated, refusing it as starting past the wait. */
    async #waitInstantiated(signal: AbortSignal): Promise<void> {
        // read whether its own scope exists, which its instantiation records first
        const isInstantiated = async () => {
            const [scope] = await this.database
                .select({ scope: Scope.table.scope })
                .from(Scope.table)
                .where(eq(Scope.table.scope, this.id));

            return scope !== undefined;
        };
        if (await isInstantiated()) {
            return;
        }

        // wait for the instantiation's commit, then refuse a space still waiting with when to ask again
        const deadline = Deadline.request(
            this.machine.environment.telemetry.context.active(),
            this.machine.clock,
        );
        const waited = AbortSignal.any([signal, deadline.signal]);
        await this.database.log.waitUntil(isInstantiated, waited).catch((error: unknown) => {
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

    /** Stop the space's workload, then release what the machine opened for it. */
    close(): Promise<void> {
        // close the space in its span
        return this.machine.scope.span(
            "destack.space.close",
            { "destack.space.id": this.id },
            async () => {
                try {
                    // release the store's sockets first, their clients resuming elsewhere
                    this.machine.hibernation?.release(this.id);

                    // stop the store's controllers, then the instances they ran, telemetry receivers last
                    const { scope } = this.machine;
                    const receivers = (this.#start?.mounts ?? []).filter(
                        (each) => each.name === OTLP_MOUNT,
                    );
                    await scope.span("destack.space.close.controllers", {}, async () =>
                        this.#instance?.stopControllers(),
                    );
                    await scope.span("destack.space.close.instances", {}, () =>
                        stopInstances(
                            this.database,
                            this.id,
                            this.machine.runtimes,
                            new Set(receivers.map((each) => each.installationId)),
                        ),
                    );

                    // stop the store's servers, the builtin receivers among them
                    await scope.span("destack.space.close.servers", {}, async () =>
                        this.#instance?.close(),
                    );
                } finally {
                    await this.volume.close();
                    this.health.set("stopped", "the space closed");
                }
            },
        );
    }

    /** Retain the builds the space runs and waits for in the machine's builds. */
    async #root(
        installed: readonly InstallationBuild[],
        unavailable: readonly Digest[],
    ): Promise<void> {
        const images = installed.map((each) => each.image);
        await this.machine.retain(this.id, [...images, ...unavailable]);
    }

    /** Apply a primary's installed set, report the space up, and report serving once none waits. */
    async #reconcile(signal: AbortSignal): Promise<void> {
        // read the start's role
        const serving = present(this.#start, `the serving of ${this.id}`);
        let unavailable: readonly Digest[] = [];
        let isServing = false;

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
            const rows = await this.#serveInstalled(installed, signal);
            const failed = rows.filter((row) => this.#failed.has(row.id)).map((row) => row.name);
            this.health.set(
                "up",
                failed.length === 0
                    ? "the space serves its installed set"
                    : `the space serves its installed set except ${failed.join(", ")}`,
            );
            isServing =
                rows.length > 0 && rows.every((row) => installation.progress(row) !== "waiting");
        }

        // tell the universe once a primary serves or refuses each installation at its revision
        if (isServing) {
            await this.machine.scope.span("destack.space.serve.report", {}, () =>
                this.#reportServing(),
            );
        }

        // retry once a build the space's forges cannot answer yet arrives, as an image pull backs off
        if (unavailable.length > 0) {
            throw InstallationError.of(
                "BUILD_UNAVAILABLE",
                `space '${this.id}' is unavailable: waits for builds '${unavailable.join(", ")}'`,
            );
        }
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
                const isKept = await this.#isComplete(image);
                if (!isKept) {
                    unavailable.push(image);
                }

                return isKept ? await this.builds.root(image) : undefined;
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

    /** Report to the universe that this machine serves the space, unless its placement says so. */
    async #reportServing(): Promise<void> {
        // read the placement, reporting at its current epoch
        const { placement, status } = present(
            await this.machine.directory.placement(this.id),
            `the placement of ${this.id}`,
        );
        if (status === "serving") {
            return;
        }

        await this.session(this.machine.credential).client(accountPackage).placement.report({
            accountId: placement.scope,
            id: this.id,
            epoch: placement.epoch,
            status: "serving",
        });
    }

    /** Read whether the space and its instances serve. */
    async readiness(): Promise<HealthState> {
        // read the space's own state first
        const own = this.health.check();
        if (own.status !== "up") {
            return own;
        }

        // report the first starting or failed instance
        const unready = await this.database
            .snapshot()
            .read(instance.table)
            .findMany({ where: { status: { in: ["starting", "failed"] } } });
        const starting = unready.find((row) => row.status === "starting");
        const failed = unready.find((row) => row.status === "failed");
        if (starting !== undefined) {
            return {
                status: "starting",
                reason: `instance ${starting.id} starts: ${starting.message}`,
            };
        } else if (failed !== undefined) {
            return { status: "down", reason: `instance ${failed.id} failed: ${failed.message}` };
        }

        return own;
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
                this.machine.hibernation?.release(this.id);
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
        return this.#current().mounts.filter((each) => each.installationId === installationId);
    }

    /** Publish each of an account's packages in a stored image for a caller, moving a channel. */
    async publish(
        store: BuildStore,
        image: Digest,
        account: AccountReference,
        channel: string,
        commit: string,
        caller: Caller,
        requested: GrantDetail,
    ): Promise<readonly PackageRelease[]> {
        // push the image and publish the account's packages in it, for the caller under the grant the space asks
        const home = Account.home(account.id);
        const session = this.session(this.onBehalfOf(caller, requested));
        await this.machine.push(store, image, account.id, session.fetch(registryPackage.id));
        const registry = session.client(registryPackage, {
            partition: home,
            url: this.machine.directory,
        });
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
        const home = await findOwnerHome(this.machine, repository, repositoryId);

        return this.#registry(home).repository.pull({ spaceId: home, id: repositoryId });
    }

    /** Exchange the space's token for a caller's under a grant, refused without consent. */
    async exchange(caller: Caller, requested: GrantDetail): Promise<string> {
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
        const gateway = await this.#current().gateway.promise;
        await gateway.telemetry(spec, signal, body);
    }

    /** Forward a telemetry export to each installation that receives it. */
    async observe(signal: OtlpSignal, body: unknown): Promise<void> {
        // read the installations taking exports
        const self = principal.space.reference(Scope.universe.id, this.id);
        const receivers = this.#current().mounts.filter((each) => each.name === OTLP_MOUNT);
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

    /** Borrow a connection's credential and its resource at its account's home, as the consumer. */
    async borrow(
        lent: { readonly scope: string; readonly id: Identifier<"connection"> },
        consumer: Subject,
    ): Promise<ConnectionLease> {
        // call the connections' primary in the home of the scope's account as the consumer
        const home = await accountObject.Account.homeOf(this.database.snapshot(), lent.scope);
        const session = this.session(this.identityOf(consumer));
        const primary = session.client(connectionPackage, {
            partition: home,
            url: this.machine.directory,
        });

        return primary.connection.lease({ scope: lent.scope, id: lent.id });
    }

    /** Append an account's uses of a page of readings at its payer's home, as the machine. */
    async append(page: CursorPage): Promise<void> {
        const { directory, environment } = this.machine;
        const session = this.session(this.machine.credential);
        for (const use of await foldUsage(page, environment.crypto)) {
            // record the usage at the payer's home, whose seller reads it under the payer's grant
            const payer = await session.client(accountPackage).placement.payer({
                accountId: use.accountId,
                id: this.id,
            });
            const home = Account.home(payer);
            const stack = session.client(installationPackage, { partition: home, url: directory });
            await stack.usage.append({ ...use, accountId: payer });
        }
    }

    /** Read what the current start of the workload serves with, refusing before it serves. */
    #current(): SpaceStart {
        return present(this.#start, `the workload of ${this.id}`);
    }
}

/** A machine's space, which the process running the machine binds for its workload. */
export const machineSpace = new ResourceHandle<Space>(import.meta.destack.package, "space");

/** The workload of one space a machine serves. */
export const spaceWorkload = defineWorkload({
    name: "machine",
    start: (context) => machineSpace.get(context.resources).serve(context),
});
