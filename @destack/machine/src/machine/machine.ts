import { Failure } from "@destack/error";
import { ObjectError } from "@destack/object/error";
import { BuildImage, BuildManifest, type BuildReader } from "@destack/package/manifest";
import { BuildObject, type BuildStore, RemoteBuildStore } from "@destack/build/store";
import type { BuildBundle, BuildBundleRuntime } from "@destack/build/bundle";
import type * as packageRuntime from "@destack/package/runtime";
import { Traffic } from "../gateway/traffic.ts";
import { Authentication, Caller, principal } from "@destack/access";
import type { ChainOptions } from "@destack/access/authorizer";
import { InstallationOrigin, UniverseOrigin } from "@destack/account/address";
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
import { IdentityRegistry } from "@destack/account/identity";
import * as accountObject from "@destack/account/object";
import { Account, Identity, Key, placement } from "@destack/account/object";
import accountPackage from "@destack/account/package";
import { Cache, eq, TABLE, Table, type SelectRecord } from "@destack/db";
import type {
    BlobUpload,
    DatabaseConnection,
    Snapshot,
    Controller,
    Following,
    Alarm,
} from "@destack/db/database";
import {
    type Environment,
    type FetchOptions,
    copyRequest,
    HostAddress,
    Once,
    abortable,
    WebSocketUpgrade,
} from "@destack/environment";
import { Release, packageObject, release } from "@destack/registry/object";
import registryPackage from "@destack/registry/package";
import { RegistryError } from "@destack/registry/error";
import type { Keyring } from "@destack/identity";
import {
    CallError,
    ClaimLookup,
    claimTable,
    type Fetch,
    ReleaseSource,
    type KnownDeclaration,
    ObjectDescription,
    type ObjectType,
    ObjectTypePool,
    PackageDescription,
    Shape,
    type MethodInput,
    type Package,
    PackageMount,
    SERVER_EXPORT,
    SpaceMount,
    ObjectStorePath,
} from "@destack/object";
import { VIEW_EXPORT } from "@destack/view/declare";
import {
    PackageImplementation,
    type ProcedureContext,
    type RequestContext,
    type Server,
    Health,
    type HealthState,
    type ObjectStore,
    type Voucher,
} from "@destack/object/server";
import {
    Distribution,
    type graph,
    type PackageBuild,
    PackageId,
    PackageName,
    PackageRelease,
} from "@destack/package";
import type { Setting } from "@destack/setting";
import { InstallationError } from "@destack/installation/error";
import {
    TUNNEL_PATH,
    TUNNEL_TOKEN_LIFETIME_MILLISECONDS,
    TunnelClient,
    type TunnelStatus,
} from "@destack/tunnel";
import { Bearer, type PartitionId, SPACE_KEY, TokenVerifier } from "@destack/access/token";
import {
    ObjectReference,
    ObjectTypeReference,
    ReplicaSet,
    Scope,
    type Publisher,
    type Subject,
} from "@destack/sync";
import {
    type EphemeralHost,
    HibernationHost,
    type SocketDelivery,
    Workload,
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
import { KNOWN_TYPES } from "@destack/installation/stack";
import type { BuildKey } from "@destack/installation/object";
import type { Runtime } from "../runtime/runtime.ts";
import { Handoff } from "../transfer/handoff.ts";
import { computer, MachineEnrollment } from "../computer/device/object/index.ts";
import { Space, type SpaceStorage, SpaceRequest } from "../space/index.ts";
import { findOwnerHome } from "./registry.ts";
import { TelemetryScope } from "@destack/telemetry";
import { MachineError } from "../error/index.ts";

/** How long the machine's and its spaces' services drain accepted requests at a stop. */
export const DRAIN_TIMEOUT_MILLISECONDS = 10000;

/** The exports a machine imports into its process. */
export const MACHINE_IMPORTS = [SERVER_EXPORT, VIEW_EXPORT] as const;

/**
 * The declarations of images a machine keeps, the least recently used dropped first.
 *
 * A space runs a few images, and a process's spaces mostly share releases, so 64 covers many.
 */
const DECLARED_IMAGES = 64;

/** The dependency build resolutions kept per machine, least recently used dropped first. */
const RESOLVED_DEPENDENCIES = 256;

/** The origin this machine calls its own spaces at, through itself, not the network. */
const OWN_MACHINE = "http://machine.invalid";

/** How long this machine's own calls as itself to its spaces last: a minute, one call's latency. */
const MACHINE_CALL_MILLISECONDS = 60_000;

/** The prefix of the root retaining a space's builds in its machine's builds. */
const SPACE_ROOT_PREFIX = "space:";

/** The immutable revision description of an image, before storing its blobs per space. */
export interface ImageRevision {
    /** The installable builds the image requires. */
    readonly dependencies: PackageBuild[];
    /** The state blobs its declarations require, by declaration name. */
    readonly states: readonly (readonly [string, BlobUpload])[];
    /** The root package's version. */
    readonly release: string;
    /** The serialized declarations blob for upgrade planning. */
    readonly declarations: BlobUpload;
}

/** The object descriptions an image's own builds declare, with its root package identifier. */
interface ImageObjects {
    /** The image's root package identifier. */
    readonly root: PackageId;
    /** The object descriptions of the image's non-builtin builds. */
    readonly descriptions: readonly ObjectDescription[];
}

/** Cached immutable metadata of one image digest on a machine. */
export class MachineImage {
    /** The image's non-builtin object descriptions and root package, loaded once. */
    #objects: Promise<ImageObjects> | undefined;
    /** The image's root build declarations, loaded once. */
    #declarations: Promise<graph.Declaration[]> | undefined;
    /** The image's required space settings, loaded once. */
    #requiredSettings: Promise<readonly Setting[]> | undefined;
    /** The image's revision description, computed once. */
    #revision: Promise<ImageRevision> | undefined;
    /** The image's installable dependencies, resolved once. */
    #dependencies: Promise<PackageBuild[]> | undefined;

    /** Load the image's non-builtin object descriptions and root package once. */
    objects(read: () => Promise<ImageObjects>): Promise<ImageObjects> {
        this.#objects ??= read().catch((error: unknown) => {
            this.#objects = undefined;
            throw error;
        });

        return this.#objects;
    }

    /** Load the image's root build declarations once. */
    declarations(read: () => Promise<BuildReader>): Promise<graph.Declaration[]> {
        this.#declarations ??= read()
            .then((reader) => reader.declarations())
            .catch((error: unknown) => {
                this.#declarations = undefined;
                throw error;
            });

        return this.#declarations;
    }

    /** Load the image's required space settings once. */
    requiredSettings(read: () => Promise<readonly Setting[]>): Promise<readonly Setting[]> {
        this.#requiredSettings ??= read().catch((error: unknown) => {
            this.#requiredSettings = undefined;
            throw error;
        });

        return this.#requiredSettings;
    }

    /** Describe the image's revision once. */
    revision(describe: () => Promise<ImageRevision>): Promise<ImageRevision> {
        this.#revision ??= describe().catch((error: unknown) => {
            this.#revision = undefined;
            throw error;
        });

        return this.#revision;
    }

    /** Resolve the image's installable dependencies once. */
    dependencies(read: () => Promise<PackageBuild[]>): Promise<PackageBuild[]> {
        this.#dependencies ??= read().catch((error: unknown) => {
            this.#dependencies = undefined;
            throw error;
        });

        return this.#dependencies;
    }
}

/** What a machine serves its spaces with: its public and its private fields. */
export type MachineOptions = Pick<
    Machine,
    | "id"
    | "environment"
    | "identity"
    | "keyring"
    | "database"
    | "storage"
    | "builds"
    | "targets"
    | "isRunner"
    | "isEnforcingEntitlements"
    | "isServingHostnames"
    | "domain"
    | "runtimes"
    | "alarm"
    | "import"
    | "endpoint"
    | "authenticate"
    | "authorizeSpace"
> & {
    /** Hand an instance's socket event to its runtime, absent where the runtime keeps them. */
    readonly instances: SocketDelivery | undefined;
    /** The object types each image declares, shared by the machines of one process. */
    readonly types: Cache<Promise<readonly ObjectType[]>>;
    /** Open the memory of the instances this machine runs in its process, by partition. */
    readonly memory?: (partition: string | undefined) => EphemeralHost;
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
    /** The Destack version the machine runs. */
    readonly destack: Version;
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

/** The enrollment of a self-hosted machine, as the approving person submits it. */
type SelfEnrollment = Extract<Enrollment, { readonly kind: "self" }>;

/** A machine: its standing at the universe, the storage of its spaces, and the spaces it serves. */
export class Machine {
    /** The universe's types a machine follows: the directory's, identities and assignments. */
    static readonly follows: readonly ObjectType[] = [
        ...Directory.objects,
        ...accountObject.Identity.objects,
        accountObject.assignment,
    ];

    /** The universe's tables a machine replicates: the ones of the types it follows. */
    static readonly replicated: readonly Table[] = Machine.follows.map((type) => type.table);

    /** The machine. */
    readonly id: Identifier<"machine">;
    /** The clock the machine runs at, and the network it sends through. */
    readonly environment: Environment;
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
    /** The storage of the machine's spaces. */
    readonly storage: SpaceStorage;
    /** The builds the machine runs: pulled releases and copies of its spaces' builds. */
    readonly builds: BuildStore;
    /** The runtimes the machine pulls builds' closures for. */
    readonly targets: readonly packageRuntime.Runtime[];
    /** The pulls in flight, by root and runtimes, which a pull of the same joins. */
    readonly #pulling = new Map<string, Promise<void>>();
    /** Each release version's image resolved so far, as the forge never moves a version's image. */
    readonly #releases = new Map<string, Promise<Digest>>();
    /** Whether the machine builds the commits its spaces' installations select. */
    readonly isRunner: boolean;
    /** Whether the machine checks its spaces' use against their accounts' entitlements. */
    readonly isEnforcingEntitlements: boolean;
    /** Whether the machine serves requests for its spaces' accounts' own hostnames. */
    readonly isServingHostnames: boolean;
    /** The runtimes running the spaces' instances, in preference order. */
    readonly runtimes: readonly Runtime[];
    /** The open WebSockets of the machine's spaces, instances and bridges, absent without any. */
    readonly hibernation: HibernationHost | undefined;
    /** The sockets this machine forwards to other origins, kept at its host, absent without one. */
    readonly bridge: SocketBridge | undefined;
    /** Set a wake-up for a space's earliest due controller key, absent where timers wake them. */
    readonly alarm: Alarm | undefined;
    /** Import an export of an image's root into the machine's process, absent for none. */
    readonly import: (image: Digest, subpath: string) => Promise<unknown>;
    /** The releases the machine ships with it, some of them builtins it runs in its process. */
    readonly distribution: Distribution;
    /** Open the memory of the instances it runs in its process, absent where its host has none. */
    readonly memory: MachineOptions["memory"];
    /** The region's relay this machine hosts, started on first use, absent where it hosts none. */
    readonly #relay = new Once<ProcessRelay | undefined>();
    /** The names of the packages its builtins build, read once. */
    #provides: Promise<ReadonlySet<string>> | undefined;
    /** The build a space installs for each required build, keyed by immutable manifest digest. */
    readonly #dependencies: Cache<Promise<PackageBuild | undefined>>;
    /** The release implementing each protocol package, indexed once from the distribution. */
    #implementations: Promise<ReadonlyMap<PackageId, PackageBuild>> | undefined;
    /** The object types each image declares, by image and its outside references' releases. */
    readonly #types: Cache<Promise<readonly ObjectType[]>>;
    /** Cached immutable metadata per image digest. */
    readonly #images: Cache<MachineImage>;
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
    /** The spaces started while serving, by space. */
    readonly #started = new Map<Identifier<"space">, Promise<Space>>();
    /** The connections to packages of the machines serving spaces, by package and space. */
    readonly #connections = new Map<string, ObjectConnection>();
    /** The connection to the account package of this machine's enrollment, once enrolled. */
    #accountConnection: Promise<ObjectConnection> | undefined;
    /** Settles once the machine's own job read an enrollment, renewed when it drains. */
    #enrolling = Promise.withResolvers<void>();
    /** Whether the machine started its spaces since it last drained. */
    #isSynced = false;
    /** Whether the machine serves its spaces, and why not. */
    readonly health: Health;
    /** The requests the machine's installations serve, the bytes they move and their CPU time. */
    readonly traffic = new Traffic();

    /** Create the cache of the object types images declare, which machines of one process share. */
    static typeCache(scope: TelemetryScope): Cache<Promise<readonly ObjectType[]>> {
        return new Cache({ name: "machine_types", capacity: DECLARED_IMAGES, scope });
    }

    /** Serve spaces with a machine's identity, its storage and its runtimes. */
    constructor(options: MachineOptions) {
        // set the machine's identity and its storage
        this.id = options.id;
        this.health = new Health(options.id, options.environment.telemetry);
        this.health.set("starting", "it has not read its enrollment yet");
        this.environment = options.environment;
        this.scope = TelemetryScope.of(import.meta.destack.package, options.environment.telemetry);
        this.#dependencies = new Cache({
            name: "machine_dependencies",
            capacity: RESOLVED_DEPENDENCIES,
            scope: this.scope,
        });
        this.#types = options.types;
        this.#images = new Cache({
            name: "machine_images",
            capacity: DECLARED_IMAGES,
            scope: this.scope,
        });
        this.identity = options.identity;
        this.keyring = options.keyring;
        this.database = options.database;
        this.directory = new Directory(options.database.snapshot());
        this.credential = {
            authorize: async (request, audience, binding) =>
                await this.authorize(audience, binding)(request),
        };
        const { snapshot } = this.directory;
        this.verifier = new TokenVerifier({
            issuers: async (issuer) =>
                Identity.trust(snapshot, issuer, (await this.universe()).issuer),
            environment: options.environment,
        });

        // set the spaces' storage, the builds and what the machine builds and enforces
        this.storage = options.storage;
        this.builds = options.builds;
        this.targets = options.targets;
        this.isRunner = options.isRunner;
        this.isEnforcingEntitlements = options.isEnforcingEntitlements;
        this.isServingHostnames = options.isServingHostnames;

        // set the runtimes and what the machine serves with them
        this.runtimes = options.runtimes;
        const { instances } = options;
        this.hibernation =
            instances === undefined
                ? undefined
                : new HibernationHost(
                      (instance, path, request) =>
                          this.#deliver(instance, path, request, instances),
                      options.environment.telemetry,
                  );
        this.bridge =
            this.hibernation === undefined
                ? undefined
                : new SocketBridge(this.hibernation, options.environment);
        this.alarm = options.alarm;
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
    }

    /** Capture a failure no request answers, as escaping the machine's background work. */
    #capture(error: unknown): void {
        this.scope.captureException(error, { isEscaped: true });
    }

    /** Pull a published image or build into the machine's builds from its package's forge. */
    pull(
        packageId: PackageId,
        root: { readonly kind: "image" | "manifest"; readonly digest: Digest },
        runtimes: readonly packageRuntime.Runtime[] | "all" = this.targets,
    ): Promise<void> {
        // join a pull of the same root for the same runtimes in flight
        const key = `${root.kind} ${root.digest} ${runtimes === "all" ? "all" : runtimes.join(",")}`;
        const known = this.#pulling.get(key);
        if (known !== undefined) {
            return known;
        }

        // pull it, forgetting the pull once it settles, as the builds tell what is stored
        const pulling = this.#pull(packageId, root, runtimes);
        this.#pulling.set(key, pulling);
        void pulling.finally(() => this.#pulling.delete(key)).catch(() => undefined);

        return pulling;
    }

    /** Pull an image or a build. */
    #pull(
        packageId: PackageId,
        root: { readonly kind: "image" | "manifest"; readonly digest: Digest },
        runtimes: readonly packageRuntime.Runtime[] | "all",
    ): Promise<void> {
        return this.scope.span(
            "destack.machine.pull",
            { "destack.package.id": packageId },
            async () => {
                // pull the root, calling its package's forge only for what the builds lack
                let opened: Promise<RemoteBuildStore> | undefined;
                const open = () => (opened ??= this.#remote(packageId, root));
                const source = {
                    read: async function* (
                        this: void,
                        objects: readonly Pick<BuildObject, "kind" | "digest">[],
                    ) {
                        if (objects.length > 0) {
                            yield* (await open()).read(objects);
                        }
                    },
                    attachments: async () => await (await open()).attachments(),
                };
                await this.builds.pull(source, root, runtimes);

                // require the root build to be the package's
                const build =
                    root.kind === "image"
                        ? (await this.builds.image(root.digest)).root
                        : root.digest;
                const built = BuildManifest.package(await this.builds.get(build));
                if (built.id !== packageId) {
                    const kind = root.kind === "image" ? "image" : "build";
                    throw RegistryError.of(
                        "MANIFEST_INVALID",
                        `${kind} '${root.digest}' is invalid: its root is a build of '${built.name}' instead of the requested package`,
                    );
                }
            },
        );
    }

    /** Read the distribution's release of a package, refusing a package it ships none of. */
    require(packageId: PackageId): PackageRelease {
        const found = this.distribution.release(packageId);
        if (found === undefined) {
            throw InstallationError.of(
                "TARGET_BLOCKED",
                `cannot follow the distribution's release of '${packageId}': not provided by this machine`,
            );
        }

        return found;
    }

    /** Load the server an image's root exports into the machine's process, absent for none. */
    async server(image: Digest): Promise<PackageImplementation | undefined> {
        // take none of a root without a server
        const module = await this.import(image, SERVER_EXPORT);
        if (module === undefined) {
            return undefined;
        }

        // refuse a module without a package implementation
        const exported = Machine.#default(module);
        if (!PackageImplementation.is(exported)) {
            throw MachineError.of(
                "SERVER_BROKEN",
                `image '${image}' must export a package implementation as its server`,
            );
        }

        return exported;
    }

    /** Load an image's root view workload into the machine's process, absent for none. */
    async views(image: Digest): Promise<Workload | undefined> {
        // take none of a root without a view workload
        const module = await this.import(image, VIEW_EXPORT);
        if (module === undefined) {
            return undefined;
        }

        // refuse a module without a workload
        const exported = Machine.#default(module);
        if (!Workload.is(exported)) {
            throw MachineError.of(
                "SERVER_BROKEN",
                `image '${image}' must export a workload from its view workload module`,
            );
        }

        return exported;
    }

    /** Read a module's default export. */
    static #default(module: unknown): unknown {
        return typeof module === "object" && module !== null && "default" in module
            ? module.default
            : undefined;
    }

    /** Open the build of the distribution's release of a package. */
    async build(packageId: PackageId): Promise<BuildReader> {
        return await this.builds.root(this.require(packageId).image);
    }

    /** Resolve a release's image: the distribution's first, else at its publisher's forge. */
    async resolve(packageId: PackageId, named: string): Promise<Digest> {
        // take the distribution's release at the version
        const shipped = PackageRelease.select(
            [...this.distribution.releases.values()],
            packageId,
            named,
        );
        if (shipped !== undefined) {
            return shipped.image;
        }

        // resolve a release version once, and a tag each time, as a tag moves
        const isVersion = Version.safeParse(named).success && Version.isRelease(named);
        const key = `${packageId}@${named}`;
        const known = isVersion ? this.#releases.get(key) : undefined;
        if (known !== undefined) {
            return known;
        }
        const resolving = this.#resolveAtForge(packageId, named);
        if (isVersion) {
            this.#releases.set(key, resolving);
            resolving.catch(() => this.#releases.delete(key));
        }

        return resolving;
    }

    /** Resolve a release's image at its publisher's forge, as the machine. */
    async #resolveAtForge(packageId: PackageId, named: string): Promise<Digest> {
        // find the release at the forge in the home of the package's publisher
        const home = await findOwnerHome(this, packageObject, packageId);
        const session = await this.session();
        const registry = session.client(registryPackage, {
            partition: home,
            url: this.directory,
        });
        const found = await Release.find(registry, home, packageId, ReleaseSource.of(named));

        return found.image;
    }

    /** Push a stored image and its builds to its account's forge, as the machine or a caller. */
    async push(
        store: BuildStore,
        image: Digest,
        account: Identifier<"account">,
        fetch?: Fetch,
    ): Promise<void> {
        return this.scope.span(
            "destack.machine.push",
            { "destack.account.id": account },
            async () => {
                // push the image's objects below its root's handle at the forge in the account's home
                const read = await store.image(image);
                const { handle } = PackageName.split(
                    BuildManifest.package(await store.get(read.root)).name,
                );
                const home = Account.home(account);
                const url = `${await this.#registryUrl(home)}${registryPackage.mounts.builds.path}/${handle}/`;
                const uploads = new RemoteBuildStore(
                    url,
                    fetch ?? this.fetch(registryPackage.id, { partition: home }),
                );
                await uploads.push(store, [image]);
            },
        );
    }

    /** Locate the forge in a home: the URL its package's mounts lie below. */
    #registryUrl(home: Identifier<"space">): Promise<string> {
        return this.directory.package(home, registryPackage.id, this.clock.now());
    }

    /** Open a published image's or build's objects at its package's forge, as the machine. */
    async #remote(
        packageId: PackageId,
        root: Pick<BuildObject, "kind" | "digest">,
    ): Promise<RemoteBuildStore> {
        // locate the forge's builds below the root's path, bound to the forge's home
        const home = await findOwnerHome(this, packageObject, packageId);
        const url = `${await this.#registryUrl(home)}${registryPackage.mounts.builds.path}/${BuildObject.path(root)}/`;

        return new RemoteBuildStore(url, this.fetch(registryPackage.id, { partition: home }));
    }

    /** Retain the builds a space runs in the machine's builds. */
    async retain(space: Identifier<"space">, images: Iterable<Digest>): Promise<void> {
        await this.builds.retain(`${SPACE_ROOT_PREFIX}${space}`, new Set(images));
    }

    /** Forget the retained builds of each space the machine no longer stores. */
    async #prune(spaces: readonly Identifier<"space">[]): Promise<void> {
        const kept = new Set(spaces.map((space) => `${SPACE_ROOT_PREFIX}${space}`));
        for (const name of (await this.builds.roots()).keys()) {
            if (name.startsWith(SPACE_ROOT_PREFIX) && !kept.has(name)) {
                await this.builds.forget(name);
            }
        }
    }

    /** Read the names of the Destack packages its builtins build, once. */
    provides(): Promise<ReadonlySet<string>> {
        this.#provides ??= this.scope.span("destack.machine.provides", {}, async () => {
            // pull each builtin's image for the machine's runtimes, then read its builds' packages
            const images = await Promise.all(
                [...this.distribution.builtins.values()].map(async (each) => {
                    await this.pull(each.package.id, { kind: "image", digest: each.image });

                    return await this.builds.image(each.image);
                }),
            );
            const builds = images.flatMap((image) => BuildImage.builds(image));
            const manifests = await Promise.all(builds.map((build) => this.builds.get(build)));

            return new Set(
                manifests.flatMap((manifest) =>
                    BuildManifest.isPackage(manifest) ? [manifest.package.name] : [],
                ),
            );
        });
        this.#provides.catch(() => {
            this.#provides = undefined;
        });

        return this.#provides;
    }

    /** Resolve the build a space installs for a required build: itself, its server, or none. */
    dependency(
        built: PackageBuild,
        read: () => Promise<BuildReader>,
    ): Promise<PackageBuild | undefined> {
        // resolve each immutable manifest once, forgetting a failed read
        return this.#dependencies.take(built.manifest, () => {
            const resolving = (async (): Promise<PackageBuild | undefined> => {
                // read the build's description, declared types and server export
                const reader = await read();
                const declared = await PackageDescription.of(reader);
                const types = await ObjectDescription.read(reader);
                const isStoring =
                    declared !== undefined &&
                    types.some((type) => ObjectDescription.isInSpace(type));
                if (!isStoring) {
                    return undefined;
                }
                const outputs = await Promise.all(
                    Object.keys(reader.manifest.outputs).map((name) => reader.output(name)),
                );
                const isServing = outputs.some((output) =>
                    Object.hasOwn(output.exports, SERVER_EXPORT),
                );
                if (isServing) {
                    return built;
                }

                // resolve a protocol's implementing release from the machine's distribution
                const indexed = await this.#implement();
                const found = indexed.get(built.package.id);
                if (found !== undefined) {
                    return found;
                }

                // refuse a protocol no release on this machine implements
                throw InstallationError.of(
                    "DEPENDENCY_BLOCKED",
                    `cannot install protocol '${built.package.id}': this machine's releases do not implement it`,
                );
            })();
            resolving.catch(() => this.#dependencies.delete(built.manifest));

            return resolving;
        });
    }

    /** Index the machine's releases by the protocol packages they implement, once. */
    #implement(): Promise<ReadonlyMap<PackageId, PackageBuild>> {
        // read every release's protocols once in parallel, keeping the first release per protocol
        this.#implementations ??= (async () => {
            // read each release's root build description from the machine's builds
            const entries = await Promise.all(
                [...this.distribution.releases.values()].map(async (each) => {
                    // pull the release root's manifest when absent, then read its declared protocols
                    const { root } = await this.builds.image(each.image);
                    if ((await this.builds.find(root)) === undefined) {
                        await this.pull(each.package.id, { kind: "manifest", digest: root }, []);
                    }
                    const described = await PackageDescription.of(await this.builds.contents(root));

                    return {
                        build: { package: each.package, manifest: root },
                        protocols: described?.protocols ?? [],
                    };
                }),
            );
            const indexed = new Map<PackageId, PackageBuild>();
            for (const { build, protocols } of entries) {
                for (const protocol of protocols) {
                    if (!indexed.has(protocol)) {
                        indexed.set(protocol, build);
                    }
                }
            }

            return indexed;
        })();
        this.#implementations.catch(() => {
            this.#implementations = undefined;
        });

        return this.#implementations;
    }

    /** Return the cached metadata entry for an immutable image digest. */
    image(digest: Digest): MachineImage {
        return this.#images.take(digest, () => new MachineImage());
    }

    /** Read an image's own object descriptions and root package once per immutable image digest. */
    #readImageObjects(image: Digest): Promise<ImageObjects> {
        return this.image(image).objects(async () => {
            // take the image's Destack builds of packages other than the builtins' builds
            const provided = await this.provides();
            const read = await this.builds.image(image);
            const builds = BuildImage.builds(read);
            const manifests = await Promise.all(
                builds.map(async (build) => [build, await this.builds.get(build)] as const),
            );
            const own = manifests.flatMap(([build, manifest]) =>
                BuildManifest.isPackage(manifest) && !provided.has(manifest.package.name)
                    ? [build]
                    : [],
            );

            // read their descriptions and the root package identifier
            const descriptions = (
                await Promise.all(
                    own.map(async (build) =>
                        ObjectDescription.read(await this.builds.contents(build)),
                    ),
                )
            ).flat();
            const root = BuildManifest.package(await this.builds.get(read.root)).id;

            return { root, descriptions };
        });
    }

    /** Declare an image's root types once per outside resolution, absent while one is unknown. */
    async types(
        image: Digest,
        resolve: (reference: ObjectTypeReference) => KnownDeclaration | undefined,
    ): Promise<readonly ObjectType[] | undefined> {
        // read the image's cached object descriptions
        const { root, descriptions: described } = await this.#readImageObjects(image);

        // resolve what they refer to outside the image and the platform, waiting while any is unknown
        const missing = ObjectTypePool.of(KNOWN_TYPES).missing(described);
        const outside = missing.map((reference) => resolve(reference));
        if (outside.some((each) => each === undefined)) {
            return undefined;
        }
        const resolved = outside.filter((each) => each !== undefined);

        // key the declaration by the image and each outside type's identity and release
        const key = [
            image,
            ...resolved
                .map(
                    (each) =>
                        `${ObjectTypeReference.key(each.typeReference)} ${each.package.version}`,
                )
                .toSorted(),
        ].join("\n");

        // declare them once per key, forgetting a failed declaration
        const declared = await this.#types.take(key, () => {
            const declaring = this.scope.span("destack.machine.types", {}, async () =>
                ObjectTypePool.of([...KNOWN_TYPES, ...resolved]).declare(described),
            );
            declaring.catch(() => this.#types.delete(key));

            return declaring;
        });

        // answer the root build's own types, its dependencies' left to their own installations
        return declared.filter((type) => type.package.id === root);
    }

    /** Read an image's bundle for a runtime, pulling missing dependency images. */
    async bundle(image: Digest, runtime: BuildBundleRuntime): Promise<BuildBundle> {
        // read the bundle, then pull each missing image below it from its package's forge
        const bundle = await this.builds.bundle(image, runtime);
        for (const missing of await bundle.missing(this.builds)) {
            await this.pull(missing.packageId, { kind: "image", digest: missing.image });
        }

        return bundle;
    }

    /** Resolve the release a source names: its registry's row or the distribution's image. */
    async select(
        packageId: PackageId,
        source: ReleaseSource,
    ): Promise<{
        readonly version: ObjectReference | undefined;
        /** The host's image it runs, absent unless this machine carries the selected release. */
        readonly hostImage: Digest | null;
    }> {
        // run the distribution's release without a registry row
        if (source.kind === "distribution") {
            return {
                version: undefined,
                hostImage: this.distribution.release(packageId)?.image ?? null,
            };
        }

        // find a release at its registry's home
        return { version: await this.#published(packageId, source), hostImage: null };
    }

    /** Find the release a version or channel selects at its registry, none if unpublished. */
    async #published(
        packageId: PackageId,
        source: Exclude<ReleaseSource, { readonly kind: "distribution" }>,
    ): Promise<ObjectReference | undefined> {
        // find the publisher's home, none while nobody has published the package yet
        const publisher = await this.directory.owner(packageObject, packageId);
        if (publisher === undefined) {
            return undefined;
        }
        const home = Account.home(publisher);

        // find the selected release at the home, none before it is published
        const session = await this.session();
        const registry = session.client(registryPackage, {
            partition: home,
            url: this.directory,
        });
        const found = await Release.find(registry, home, packageId, source).catch(
            (error: unknown) => {
                // answer none for a release not published yet, and fail otherwise
                if (Failure.of(error).reason === "RELEASE_NOT_FOUND") {
                    return undefined;
                }
                throw error;
            },
        );

        return found === undefined ? undefined : release.reference(found.scope, found.id);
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
            runtimes: this.runtimes.map((runtime) => runtime.name),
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
        const directory = Directory.shape();
        await this.database.log.waitUntil(
            () => Shape.isSynced(this.database, directory, Directory.objects),
            signal,
        );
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
            const bridge = present(this.bridge, "the machine's socket bridge");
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

    /** Send a request to another origin as it is, with a lent call's client certificate. */
    send(request: Request, options?: FetchOptions): Promise<Response> {
        // forward a WebSocket upgrade through a bridge, else send the request
        if (WebSocketUpgrade.of(request) !== undefined) {
            return present(this.bridge, "the machine's socket bridge").forward(request);
        }

        return this.environment.network.fetch(request, options);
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
            runtimes: this.runtimes.map((runtime) => runtime.name),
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

                return Handoff.connect(url, fetch, this.environment);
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

    /** Stream a followed scope's replicas: the universe's, this machine's own, or a space's. */
    publisher(scope: string): Publisher {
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
        const stackOf = async (signal: AbortSignal) => {
            // wait until this machine serves, refusing while it pauses, then call the space as itself
            await this.health.waitUp(signal);

            return this.connection(installationPackage, spaceId);
        };
        const placed = () => this.#placed(spaceId);
        const moved = (from: string | undefined, signal: AbortSignal) =>
            this.database.log.waitUntil(async () => (await placed()) !== from, signal);
        const isServing = () => this.health.status === "up";

        return {
            stream: async function* (subscription, signal) {
                // follow the space where the directory places it
                let isStreamed = false;
                while (!signal.aborted) {
                    // wait until this machine serves, then read where the directory places the space
                    const stack = await stackOf(signal);
                    const from = await placed();

                    // stream its rows, waiting out a move or a stop of this machine's serving
                    try {
                        for await (const page of stack.stream(subscription, signal)) {
                            isStreamed = true;
                            yield page;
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

    /** Read a space's placement in the directory as JSON, to see it change. */
    async #placed(spaceId: Identifier<"space">): Promise<string | undefined> {
        const row = await this.directory.snapshot
            .read(accountObject.placement.table)
            .findFirst({ where: { space: { id: spaceId } } });

        return row === undefined ? undefined : JSON.stringify(row);
    }

    /** Verify the universe's or a space's token for a package, its binding left to the caller. */
    async verify(
        request: Request,
        audience: PackageId,
        partition?: PartitionId,
    ): Promise<Authentication> {
        // refuse callers as unavailable while unenrolled, as tokens verify against the universe's issuer
        if ((await this.#enrollment()) === undefined) {
            throw present(this.health.refusal(), "the refusal of an unenrolled machine");
        }

        // verify the token toward the package
        const verified = await this.verifier.authenticate(request, {
            audience,
            now: this.clock.now(),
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

    /** List the spaces it started, the closing ones too. */
    spaces(): Promise<Space[]> {
        return Promise.all(this.#started.values());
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
        // read the machine's own state, then whether its spaces started
        if (this.health.status !== "up") {
            return this.health.check();
        } else if (!this.#isSynced) {
            return { status: "starting", reason: "it starts its spaces" };
        }

        // read each started space, none while it starts or after it failed
        const settled = await Promise.all(
            [...this.#started].map(
                async ([id, starting]): Promise<[Identifier<"space">, Space | undefined]> => [
                    id,
                    await Promise.race([starting, Promise.resolve(undefined)]).catch(
                        () => undefined,
                    ),
                ],
            ),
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
        // take a started space, a closing one too while the machine drains
        const started = this.#started.get(space);
        if (started !== undefined) {
            return started;
        }

        // refuse a start unless serving, as no stop would close the space
        const refused = this.health.refusal();
        if (refused !== undefined) {
            return Promise.reject(refused);
        }

        // start it once, refusing its calls as unavailable while a start fails
        const starting = Space.start(this, space).catch((error: unknown) => {
            // pass an unavailable start on, and name any other failure with its wait
            if (ObjectError.is(error, "SERVER_UNAVAILABLE")) {
                throw error;
            }
            const failure = Failure.of(error);
            throw ObjectError.of(
                "SERVER_UNAVAILABLE",
                `space '${space}' is unavailable: cannot start: ${failure.message}`,
                {
                    cause: error,
                    ...(failure.retryAfter === undefined ? {} : { retryAfter: failure.retryAfter }),
                },
            );
        });
        starting.catch(() => this.#started.delete(space));
        this.#started.set(space, starting);

        return starting;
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

        return placed?.placement.machine === this.id
            ? { ...placed, url: this.origin }
            : this.directory.locate(spaceId, this.clock.now());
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
        const isOwn = located.placement.machine === this.id;
        const mounted = `${SpaceMount.url(isOwn ? OWN_MACHINE : located.url, spaceId)}${PackageMount.path(handle.id)}`;
        const url = ObjectConnection.url(mounted);
        const key = `${handle.id} ${spaceId}`;
        const known = this.#connections.get(key);
        if (known?.url === url) {
            return known;
        }
        known?.close();

        // connect to another machine with this machine's token bound to the space, else to this one through itself, vouched for at each call
        const host = this.hibernation;
        const connection = ObjectConnection.open({
            scope: spaceId,
            url,
            ...(isOwn
                ? {
                      websocket: (opened: string, protocols: readonly string[]) =>
                          present(host, "the machine's sockets").open(
                              async (upgrade) =>
                                  (await this.space(spaceId)).call(
                                      handle.id,
                                      new Request(
                                          `http://space${ObjectStorePath.connect}`,
                                          upgrade,
                                      ),
                                      async () => this.#self(),
                                  ),
                              WebSocketUpgrade.to(opened, protocols),
                          ),
                  }
                : { authorize: this.authorize(handle.id, { partition: spaceId }) }),
            environment: this.environment,
        });
        this.#connections.set(key, connection);

        return connection;
    }

    /** Connect to the account package of this machine's enrollment as this machine, once. */
    #accounts(): Promise<ObjectConnection> {
        this.#accountConnection ??= this.enrolled("serving spaces").then((enrollment) =>
            ObjectConnection.open({
                url: ObjectConnection.url(
                    PackageMount.url(enrollment.universe.origin, accountPackage.id),
                ),
                authorize: this.authorize(accountPackage.id),
                environment: this.environment,
            }),
        );

        return this.#accountConnection;
    }

    /** Read the client options of a package of the machine serving a space, as this machine. */
    async options(
        handle: Pick<Package, "id">,
        spaceId: Identifier<"space">,
    ): Promise<{ readonly url: string; readonly fetch: (request: Request) => Promise<Response> }> {
        // call the space at another machine's endpoint with this machine's token bound to the space
        const located = await this.locate(spaceId);
        if (located.placement.machine !== this.id) {
            return {
                url: `${SpaceMount.url(located.url, spaceId)}${PackageMount.path(handle.id)}`,
                fetch: this.fetch(handle.id, { partition: spaceId }),
            };
        }

        // call this machine's own space as itself, through itself, verified anew at each call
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

    /** Serve a request at the machine's own hosts, in the space it names. */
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
        const isOrigin = InstallationOrigin.of(request, this.domain) !== undefined;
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

        // find the space of the name, refusing one not placed yet
        const claims = ClaimLookup.of(this.directory.snapshot.read(claimTable));
        const { domains } = await this.universe();
        const routed = await SpaceRequest.host(request, {
            domain: domains.space,
            ...SpaceRequest.served(this.directory, this.id, this.clock),
            route: (host, path, serves) => stackObject.Route.locate(claims, host, path, serves),
        }).catch((error: unknown) => CallError.response(error, this.environment.telemetry));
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
        // host none on a machine without hostnames, sockets or memory
        const { memory, hibernation } = this;
        if (!this.isServingHostnames || hibernation === undefined || memory === undefined) {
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
            hibernation,
            send: (request, options) => this.send(request, options),
            environment: this.environment,
        });
    }

    /** Report whether a request is for a space started here with the package below its mount. */
    async isSpaceRequest(request: Request): Promise<boolean> {
        // find a started space the request names, none before the machine serves
        const routed = this.health.status === "up" ? await this.#route(request) : undefined;
        const started = routed === undefined ? undefined : this.#started.get(routed.space);
        const mounted =
            routed === undefined
                ? undefined
                : PackageMount.parse(new URL(routed.request.url).pathname);
        if (started === undefined || mounted === undefined) {
            return false;
        }

        // require the space to serve the mounted package
        const { instance } = await started;

        return instance.packages.some((handle) => handle.id === mounted.packageId);
    }

    /** Build the controller serving the spaces while this machine's record states an enrollment. */
    controller(): Controller<typeof computer.table> {
        return {
            name: "destack.computer.serve",
            table: computer.table,
            when: { machineId: this.id },
            follow: (_rows, following) => this.follow(following),
        };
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

        // announce what this machine runs whether it serves or pauses
        let tunnel: AsyncDisposable | undefined;
        const announced = this.#announceServing(signal);
        try {
            // follow the replicas of this machine's status and the placements here until stopped
            const watched = [
                accountObject.machine.table[TABLE].sqlName,
                placement.table[TABLE].sqlName,
            ];
            let replicated = "";
            let current:
                | {
                      readonly status:
                          | SelectRecord<typeof accountObject.machine.table>["status"]
                          | undefined;
                      readonly placements: readonly SelectRecord<typeof placement.table>[];
                  }
                | undefined;
            let isFirst = true;
            const isChanged = async (tables: ReadonlySet<string>) => {
                // skip commits that wrote neither machine status nor placements
                if (!isFirst && !watched.some((name) => tables.has(name))) {
                    return false;
                }
                isFirst = false;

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
                await this.database.log.waitUntil(isChanged, signal);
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
                await this.#stopServing(tunnel, announced);
            } finally {
                await partition?.[Symbol.asyncDispose]();
            }
        }
    }

    /** Find the space placed here a request names at the machine's own hosts. */
    async #route(request: Request): Promise<SpaceRequest | undefined> {
        return SpaceRequest.of(request, {
            domain: this.domain,
            find: SpaceRequest.served(this.directory, this.id, this.clock).find,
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

        return CallError.response(refused, this.environment.telemetry);
    }

    /** Report whether a request carries the secret of an instance this machine runs. */
    #isInstance(request: Request): boolean {
        const secret = Bearer.token(request.headers.get("authorization"));

        return (
            secret !== undefined &&
            this.runtimes.some((runtime) => runtime.identify(secret) !== undefined)
        );
    }

    /** Serve a request in the space the machine found for it. */
    async #serve(routed: SpaceRequest | undefined, voucher?: Voucher): Promise<Response> {
        // answer 404 to a request naming no space, and move one at a former name or placed elsewhere
        if (routed === undefined) {
            return new Response(null, { status: 404 });
        } else if (routed.moved !== undefined) {
            return SpaceRequest.move(routed.moved);
        }

        // start the space and hand it the request, refusing a space that fails to start
        try {
            const space = await this.space(routed.space);

            return await space.fetch(routed.request, voucher);
        } catch (error) {
            return CallError.response(error, this.environment.telemetry);
        }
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
    #self(): Authentication {
        const now = this.clock.now();

        return {
            caller: Caller.of(principal.machine.reference(Scope.universe.id, this.id)),
            credential: {
                kind: "machine",
                id: this.id,
                audience: installationPackage.id,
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
        // start serving the spaces this machine stores
        const stored: Identifier<"space">[] = [];
        if (this.health.status !== "up") {
            this.health.set("up", "its account enables it");
            stored.push(...(await this.storage.list()));

            // let the cache collect the builds of spaces this machine no longer stores
            await this.#prune(stored);
        }

        // start each stored space and each one placed or moving here, at once, reporting each failed start
        const spaces = new Set([...stored, ...rows.map((row) => row.space.id)]);
        await Promise.all(
            [...spaces].map((space) =>
                this.space(space).catch((error: unknown) => this.#capture(error)),
            ),
        );
        this.#isSynced = true;

        // restart each space in its current role
        const started = [...this.#started];
        await Promise.all(
            started.map(([id, starting]) =>
                starting
                    .then(async (space) => {
                        const role = await space.restartIfRoleChanged();

                        // destroy a leaving space, starting none of it until its volume is deleted
                        if (role === "leaving") {
                            try {
                                await space.destroy();
                            } finally {
                                this.#started.delete(id);
                            }

                            // start it afresh while it moves here
                            if (rows.some((row) => row.space.id === id)) {
                                await this.space(id);
                            }
                        }
                    })
                    .catch((error: unknown) => this.#capture(error)),
            ),
        );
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
    ): Promise<void> {
        // drain the machine, then close the tunnel its spaces answered through
        try {
            await this.drain();
        } finally {
            await tunnel?.[Symbol.asyncDispose]();
            await announced;
            this.health.set("stopped", "it stopped serving");
        }
    }

    /** Close the connections to the spaces' machines and the account package, opened anew later. */
    #closeConnections(): void {
        // close each, forgetting them for the next serving to open anew
        for (const connection of this.#connections.values()) {
            connection.close();
        }
        this.#connections.clear();
        this.#accountConnection?.then((connection) => connection.close()).catch(reportError);
        this.#accountConnection = undefined;
    }

    /** Close every space at once, refusing with each that failed to close. */
    async #closeSpaces(): Promise<void> {
        // close every space, even when one fails, each answering its instances until it closes
        const started = await Promise.allSettled(
            [...this.#started].map(async ([id, space]) => ({ id, space: await space })),
        );

        // close each started space, then forget it, a failed start having opened nothing
        const closed = await Promise.allSettled(
            started.flatMap((result) =>
                result.status === "fulfilled"
                    ? [
                          result.value.space
                              .close()
                              .finally(() => this.#started.delete(result.value.id)),
                      ]
                    : [],
            ),
        );

        // refuse with every space that failed to close
        const failures = closed.flatMap((result): unknown[] =>
            result.status === "rejected" ? [result.reason] : [],
        );
        if (failures.length > 0) {
            throw new AggregateError(failures, "some spaces did not close");
        }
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
                present(this.hibernation, "the machine's sockets").open(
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
