import { Cache, type Telemetry } from "@destack/environment";
import { Failure } from "@destack/error";
import {
    type BuildPull,
    BuildObject,
    BuildOrigin,
    type BuildStore,
    RemoteBuildStore,
} from "@destack/build/store";
import type * as packageRuntime from "@destack/package/runtime";
import type { BlobUpload } from "@destack/db";
import type { TelemetryScope } from "@destack/telemetry";
import { Account } from "@destack/account/object";
import type { Directory, Session } from "@destack/account/client";
import { InstallationError } from "@destack/installation/error";
import { KNOWN_TYPES } from "@destack/installation/stack";
import { ENGINE_TYPES } from "../space/database.ts";
import type { BuildKey } from "@destack/installation/object";
import {
    type Fetch,
    type KnownDeclaration,
    ObjectDescription,
    type ObjectType,
    ObjectTypePool,
    ReleaseSource,
    SERVER_EXPORT,
} from "@destack/object";
import { PackageServer } from "@destack/object/server";
import { Workload } from "@destack/object/workload";
import {
    Distribution,
    type PackageBuild,
    PackageId,
    PackageName,
    PackageRelease,
} from "@destack/package";
import {
    BuildImage,
    BuildManifest,
    type BuildReader,
    type ImportMap,
    type BuildFileCache,
} from "@destack/package/manifest";
import { packageObject, Release } from "@destack/registry/object";
import registryPackage from "@destack/registry/package";
import { type Digest, type Identifier, Version } from "@destack/schema";
import type { Setting } from "@destack/setting";
import { ObjectTypeReference } from "@destack/sync";
import { VIEW_EXPORT } from "@destack/view/declare";
import { MachineError } from "../error/index.ts";
import { findOwnerHome } from "./registry.ts";

/** Cached image handles: 64 holds about twice a 30-image working set across rollovers. */
const DECLARED_IMAGES = 64;

/** The most revision blob bytes a machine caches across images: 16 MiB. */
const REVISION_CACHE_BYTES = 16 * 1024 * 1024;

/** The versions and images of releases a machine caches, about 200 bytes each. */
const CACHED_RELEASES = 256;

/** The dependency build resolutions kept per machine, least recently used dropped first. */
const RESOLVED_DEPENDENCIES = 64;

/** The prefix of the root retaining a space's builds in its machine's builds. */
const SPACE_ROOT_PREFIX = "space:";

/** The immutable revision spec of a build image, before storing its blobs per space. */
export interface BuildImageRevision {
    /** The installable builds the image requires. */
    readonly dependencies: PackageBuild[];
    /** The state blobs its declarations require, by declaration name. */
    readonly states: readonly (readonly [string, BlobUpload])[];
    /** The root package's version. */
    readonly release: string;
    /** The serialized declarations blob for upgrade planning. */
    readonly declarations: BlobUpload;
}

/** The object descriptions a build image's own builds declare, with its root package identifier. */
interface BuildImageObjects {
    /** The image's root package identifier. */
    readonly root: PackageId;
    /** The object descriptions of the image's non-builtin builds. */
    readonly descriptions: readonly ObjectDescription[];
}

/** What a machine reads from one image, its values shared by the machines of an isolate. */
class BuildImageEntry {
    /** The image. */
    readonly #digest: Digest;
    /** The values read from files, an image being one. */
    readonly #fileCache: BuildFileCache;
    /** The revision specs of images, bounded separately from raw file reads. */
    readonly #revisions: Cache<BuildImageRevision>;
    /** The image's non-builtin object descriptions while being read, joining concurrent reads. */
    #objects: Promise<BuildImageObjects> | undefined;
    /** The image's root build reader while opening, joining concurrent opens. */
    #root: Promise<BuildReader> | undefined;
    /** The image's dependency build readers while opening, joining concurrent opens. */
    #readers: Promise<readonly BuildReader[]> | undefined;

    /** Read an image through the machine's file and revision caches. */
    constructor(digest: Digest, fileCache: BuildFileCache, revisions: Cache<BuildImageRevision>) {
        this.#digest = digest;
        this.#fileCache = fileCache;
        this.#revisions = revisions;
    }

    /** Load an image's non-builtin object descriptions, joining a read in flight. */
    objects(read: () => Promise<BuildImageObjects>): Promise<BuildImageObjects> {
        this.#objects ??= read().finally(() => {
            this.#objects = undefined;
        });

        return this.#objects;
    }

    /** Load the image's required space settings once. */
    requiredSettings(read: () => Promise<readonly Setting[]>): Promise<readonly Setting[]> {
        return this.#derive("required settings", read);
    }

    /** Describe the image's revision once, joining a describe in flight. */
    revision(describe: () => Promise<BuildImageRevision>): Promise<BuildImageRevision> {
        return this.#revisions.load(this.#digest, describe);
    }

    /** Resolve the image's installable dependencies once. */
    dependencies(read: () => Promise<PackageBuild[]>): Promise<PackageBuild[]> {
        return this.#derive("dependencies", read);
    }

    /** Open the image's root build reader, joining an open in flight. */
    root(read: () => Promise<BuildReader>): Promise<BuildReader> {
        this.#root ??= read().finally(() => {
            this.#root = undefined;
        });

        return this.#root;
    }

    /** Open the image's dependency build readers, joining an open in flight. */
    readers(read: () => Promise<readonly BuildReader[]>): Promise<readonly BuildReader[]> {
        this.#readers ??= read().finally(() => {
            this.#readers = undefined;
        });

        return this.#readers;
    }

    /** Read the digest of the image linked to the machine's platform once. */
    link(read: () => Promise<Digest>): Promise<Digest> {
        return this.#derive("link", read);
    }

    /** Build an import map for a runtime and base URL once. */
    importMap(key: string, read: () => Promise<ImportMap>): Promise<ImportMap> {
        return this.#derive(`import map ${key}`, read);
    }

    /** Derive a value from the image once, weighed by its JSON. */
    #derive<Value>(name: string, read: () => Promise<Value>): Promise<Value> {
        const size = (value: Value) => JSON.stringify(value).length;

        return this.#fileCache.derive({ digest: this.#digest, size }, name, read);
    }
}

/** The dependencies a build cache needs from its machine to resolve and pull releases. */
export interface BuildCacheOptions {
    /** The machine's build store. */
    readonly store: BuildStore;
    /** The machine's shipped distribution. */
    readonly distribution: Distribution;
    /** The runtimes the machine pulls builds for. */
    readonly targets: readonly packageRuntime.Runtime[];
    /** The Destack version the machine runs. */
    readonly destack: string;
    /** The shared type cache, created when omitted. */
    readonly types?: Cache<readonly ObjectType[]>;
    /** The shared revision cache, created when omitted. */
    readonly revisions?: Cache<BuildImageRevision>;
    /** The machine's telemetry scope. */
    readonly scope: TelemetryScope;
    /** The machine's directory replica. */
    readonly directory: Directory;
    /** The handles of the accounts whose releases run in isolates that all spaces share. */
    readonly publishers: readonly string[];
    /** The machine's clock. */
    readonly now: () => number;
    /** Import a compiled module export from an image into this process. */
    readonly importModule: (image: Digest, subpath: string) => Promise<unknown>;
    /** Open the machine's session for registry queries. */
    readonly session: () => Promise<Session>;
    /** Build an authenticated fetch for a package at a partition. */
    readonly fetch: (
        packageId: PackageId,
        options: { readonly partition: Identifier<"space"> },
    ) => Fetch;
}

/** Machine-wide cache of releases, images, manifests, object types, bundles and import maps. */
export class BuildCache {
    /** Create an empty type cache shared across a process or isolate. */
    static typeCache(
        telemetry: Pick<Telemetry, "meters" | "finalizers">,
    ): Cache<readonly ObjectType[]> {
        return new Cache({
            name: "machine_types",
            capacity: DECLARED_IMAGES,
            telemetry,
        });
    }

    /** Create an empty revision cache shared across a process or isolate. */
    static revisionCache(
        telemetry: Pick<Telemetry, "meters" | "finalizers">,
    ): Cache<BuildImageRevision> {
        return new Cache({
            name: "machine_revisions",
            capacity: REVISION_CACHE_BYTES,
            weigh: (_key, { declarations, states }) =>
                states.reduce((bytes, [, blob]) => bytes + blob.size, declarations.size),
            telemetry,
        });
    }

    /** The machine's build store. */
    readonly store: BuildStore;
    /** The machine's shipped distribution. */
    readonly distribution: Distribution;
    /** The runtimes the machine pulls builds for. */
    readonly targets: readonly packageRuntime.Runtime[];
    /** The Destack version the machine runs. */
    readonly destack: string;
    /** The shared declared-type cache. */
    readonly #types: Cache<readonly ObjectType[]>;
    /** The shared revision spec cache. */
    readonly #revisions: Cache<BuildImageRevision>;
    /** Cached per-digest build image metadata. */
    readonly #images: Cache<BuildImageEntry>;
    /** Cached dependency resolutions by manifest digest. */
    readonly #dependencies: Cache<Promise<PackageBuild | undefined>>;
    /** Cached versions and images of releases read at their registry, by release. */
    readonly #versions: Cache<Pick<Release, "version" | "image">>;
    /** In-flight pulls by package, root kind, digest and runtime set. */
    readonly #pulling = new Map<string, Promise<void>>();
    /** Resolved release versions by package and version. */
    readonly #releases = new Map<string, Promise<Digest>>();
    /** Loaded package servers, cached by immutable image digest. */
    readonly #servers = new Map<Digest, Promise<PackageServer | undefined>>();
    /** Loaded view workloads, cached by immutable image digest. */
    readonly #views = new Map<Digest, Promise<Workload | undefined>>();
    /** Protocol-to-release index of the distribution, loaded once. */
    #implementations: Promise<ReadonlyMap<PackageId, PackageBuild>> | undefined;
    /** The host callbacks and directory access. */
    readonly #options: BuildCacheOptions;

    /** Create a build cache over a machine's build store and distribution. */
    constructor(options: BuildCacheOptions) {
        // store the build store, distribution and caches
        this.#options = options;
        this.store = options.store;
        this.distribution = options.distribution;
        this.targets = options.targets;
        this.destack = options.destack;
        const { telemetry } = options.store.environment;
        this.#types = options.types ?? BuildCache.typeCache(telemetry);
        this.#revisions = options.revisions ?? BuildCache.revisionCache(telemetry);
        this.#images = new Cache({
            name: "machine_images",
            capacity: DECLARED_IMAGES,
            telemetry,
        });
        this.#dependencies = new Cache({
            name: "machine_dependencies",
            capacity: RESOLVED_DEPENDENCIES,
            telemetry,
        });
        this.#versions = new Cache({
            name: "machine_releases",
            capacity: CACHED_RELEASES,
            telemetry,
        });
    }

    /** The toolchain key for builds produced on this machine. */
    get toolchain(): Pick<BuildKey, "destack" | "layer"> {
        return { destack: this.destack, layer: this.store.layer.digest ?? null };
    }

    /** Pull an image or build into the machine's build store once. */
    pull(
        packageId: PackageId,
        root: { readonly kind: "image" | "manifest"; readonly digest: Digest },
        runtimes: readonly packageRuntime.Runtime[] | "all" = this.targets,
        has: BuildPull["has"] = [],
    ): Promise<void> {
        // reuse an in-flight pull for the same root and runtime set
        const target = runtimes === "all" ? "all" : [...runtimes].toSorted().join(",");
        const key = `${packageId} ${root.kind} ${root.digest} ${target}`;
        const active = this.#pulling.get(key);
        if (active !== undefined) {
            return active;
        }

        // pull once and forget when settled
        const pulling = this.#pull(packageId, root, runtimes, has);
        this.#pulling.set(key, pulling);
        void pulling.finally(() => this.#pulling.delete(key)).catch(() => undefined);

        return pulling;
    }

    /** Pull an image or build from its package's forge into the build store. */
    #pull(
        packageId: PackageId,
        root: { readonly kind: "image" | "manifest"; readonly digest: Digest },
        runtimes: readonly packageRuntime.Runtime[] | "all",
        has: BuildPull["has"],
    ): Promise<void> {
        return this.#options.scope.span(
            "destack.machine.pull",
            { "destack.package.id": packageId },
            async () => {
                // open the remote store once the pull reads from it
                const open = () => this.#remote(packageId, root);
                const source = {
                    closure: async function* (
                        this: void,
                        ...given: Parameters<BuildStore["closure"]>
                    ) {
                        yield* (await open()).closure(...given);
                    },
                };
                const origin = BuildOrigin.package(packageId);
                await this.store.pull(source, root, runtimes, origin, has);
            },
        );
    }

    /** Read the distribution's release of a package, refusing one it does not ship. */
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

    /** Load the server an image's root exports into this process, absent for none. */
    server(image: Digest): Promise<PackageServer | undefined> {
        // reuse a previously loaded server for this immutable image
        const cached = this.#servers.get(image);
        if (cached !== undefined) {
            return cached;
        }
        const loading = this.#loadServer(image).catch((error: unknown) => {
            this.#servers.delete(image);
            throw error;
        });
        this.#servers.set(image, loading);

        return loading;
    }

    /** Load and validate the server an image's root exports, absent for none. */
    async #loadServer(image: Digest): Promise<PackageServer | undefined> {
        // skip images without a server export
        const module = await this.#options.importModule(image, SERVER_EXPORT);
        if (module === undefined) {
            return undefined;
        }

        // validate the default export is a package server
        const exported = BuildCache.#default(module);
        if (!PackageServer.is(exported)) {
            throw MachineError.of("SERVER_BROKEN", `image '${image}' must export a package server`);
        }

        return exported;
    }

    /** Load an image's root view workload into this process, absent for none. */
    views(image: Digest): Promise<Workload | undefined> {
        // reuse a previously loaded view workload for this immutable image
        const cached = this.#views.get(image);
        if (cached !== undefined) {
            return cached;
        }
        const loading = this.#loadViews(image).catch((error: unknown) => {
            this.#views.delete(image);
            throw error;
        });
        this.#views.set(image, loading);

        return loading;
    }

    /** Load and validate an image's root view workload, absent for none. */
    async #loadViews(image: Digest): Promise<Workload | undefined> {
        // skip images without a view workload export
        const module = await this.#options.importModule(image, VIEW_EXPORT);
        if (module === undefined) {
            return undefined;
        }

        // validate the default export is a workload
        const exported = BuildCache.#default(module);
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

    /** Open the root build of the distribution's release of a package. */
    async build(packageId: PackageId): Promise<BuildReader> {
        return await this.store.root(this.require(packageId).image);
    }

    /** Resolve a release's image from the distribution first, else at its publisher's forge. */
    async resolve(packageId: PackageId, named: string): Promise<Digest> {
        // prefer the distribution's release when it matches
        const shipped = PackageRelease.select(
            [...this.distribution.releases.values()],
            packageId,
            named,
        );
        if (shipped !== undefined) {
            return shipped.image;
        }

        // cache immutable versions, re-resolving moving tags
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

    /** Report whether an image is a release that one of the machine's publishers published. */
    async isPublished(packageId: PackageId, image: Digest): Promise<boolean> {
        // require one of the publishers to own the package
        const { directory, publishers } = this.#options;
        const [owner, ...holders] = await Promise.all([
            directory.owner(packageObject, packageId),
            ...publishers.map((handle) => directory.holder(handle)),
        ]);
        const isOwned = holders.some((held) => held?.state === "active" && held.id === owner);
        if (!isOwned) {
            return false;
        }

        // compare the image with the one published at its version
        const { version } = BuildManifest.package((await this.store.root(image)).manifest);
        const published = await this.resolve(packageId, version).catch((error: unknown) => {
            if (Failure.of(error).reason === "RELEASE_NOT_FOUND") {
                return undefined;
            }
            throw error;
        });

        return published === image;
    }

    /** Resolve a release's image at its publisher's forge. */
    async #resolveAtForge(packageId: PackageId, named: string): Promise<Digest> {
        // locate the publisher's home and query its registry
        const home = await findOwnerHome(this.#options, packageObject, packageId);
        const session = await this.#options.session();
        const registry = session.client(registryPackage, {
            partition: home,
            url: this.#options.directory,
        });
        const found = await Release.find(registry, home, packageId, ReleaseSource.of(named));

        return found.image;
    }

    /** Push a stored image and its builds to an account's forge as one of its publishers. */
    async push(
        store: BuildStore,
        image: Digest,
        account: Identifier<"account">,
        fetch: Fetch,
    ): Promise<void> {
        return this.#options.scope.span(
            "destack.machine.push",
            { "destack.account.id": account },
            async () => {
                // push under the root package handle at the account's home forge
                const read = await store.image(image);
                const { handle } = PackageName.split(
                    BuildManifest.package(await store.get(read.root)).name,
                );
                const home = Account.home(account);
                const url = `${await this.#registryUrl(home)}${registryPackage.mounts.builds.path}/${handle}/`;
                const uploads = new RemoteBuildStore(url, fetch);
                await uploads.push(store, [image]);
            },
        );
    }

    /** Locate the forge in a home space. */
    #registryUrl(home: Identifier<"space">): Promise<string> {
        return this.#options.directory.package(home, registryPackage.id, this.#options.now());
    }

    /** Open a published image's or build's remote store at its package's forge. */
    async #remote(
        packageId: PackageId,
        root: Pick<BuildObject, "kind" | "digest">,
    ): Promise<RemoteBuildStore> {
        const home = await findOwnerHome(this.#options, packageObject, packageId);
        const url = `${await this.#registryUrl(home)}${registryPackage.mounts.builds.path}/${BuildObject.path(root)}/`;

        return new RemoteBuildStore(
            url,
            this.#options.fetch(registryPackage.id, { partition: home }),
        );
    }

    /** Retain the builds a space runs in the machine's build store. */
    async retain(space: Identifier<"space">, images: Iterable<Digest>): Promise<void> {
        await this.store.retain(`${SPACE_ROOT_PREFIX}${space}`, new Set(images));
    }

    /** Forget the retained builds of a space. */
    async forget(space: Identifier<"space">): Promise<void> {
        await this.store.forget(`${SPACE_ROOT_PREFIX}${space}`);
    }

    /** Forget the retained builds of spaces this machine no longer stores. */
    async prune(spaces: readonly Identifier<"space">[]): Promise<void> {
        const kept = new Set(spaces.map((space) => `${SPACE_ROOT_PREFIX}${space}`));
        for (const name of (await this.store.roots()).keys()) {
            if (name.startsWith(SPACE_ROOT_PREFIX) && !kept.has(name)) {
                await this.store.forget(name);
            }
        }
    }

    /** Resolve the build a space installs for a required build: itself, its server, or none. */
    dependency(
        built: PackageBuild,
        read: () => Promise<BuildReader>,
    ): Promise<PackageBuild | undefined> {
        return this.#dependencies.take(built.manifest, () => {
            const resolving = (async (): Promise<PackageBuild | undefined> => {
                // classify the build from its manifest's space role, reading the layer first
                const layered = this.store.layer.manifest(built.manifest);
                const manifest =
                    layered === undefined
                        ? ((await this.store.find(built.manifest)) ?? (await read())).manifest
                        : await layered;
                if (manifest.space === undefined) {
                    return undefined;
                }
                if (manifest.space === "server") {
                    return built;
                }

                // resolve a protocol's implementing release from the distribution
                const indexed = await this.#implement();
                const found = indexed.get(built.package.id);
                if (found !== undefined) {
                    return found;
                }

                // refuse an unimplemented protocol
                throw InstallationError.of(
                    "DEPENDENCY_BLOCKED",
                    `cannot install protocol '${built.package.id}': this machine's releases do not implement it`,
                );
            })();
            resolving.catch(() => this.#dependencies.delete(built.manifest));

            return resolving;
        });
    }

    /** Index the distribution's releases by the protocol packages they implement, once. */
    #implement(): Promise<ReadonlyMap<PackageId, PackageBuild>> {
        this.#implementations ??= (async () => {
            // read the protocols of each release this machine has, others coming from their forges
            const entries: {
                readonly build: PackageBuild;
                readonly protocols: readonly PackageId[];
            }[] = [];
            for (const each of this.distribution.releases.values()) {
                const isHere =
                    this.store.layer.image(each.image) !== undefined ||
                    (await this.store.contains(each.image));
                if (isHere) {
                    const { root } = await this.store.image(each.image);
                    const { protocols = [] } = await this.store.get(root);
                    entries.push({ build: { package: each.package, manifest: root }, protocols });
                }
            }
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
    image(digest: Digest): BuildImageEntry {
        return this.#images.take(
            digest,
            () => new BuildImageEntry(digest, this.store.fileCache, this.#revisions),
        );
    }

    /** Read an image's object descriptions and root package from a store once. */
    #readImageObjects(
        image: Digest,
        store: Pick<BuildStore, "image" | "get" | "contents">,
    ): Promise<BuildImageObjects> {
        return this.image(image).objects(async () => {
            // take the image's non-builtin Destack builds
            const read = await store.image(image);
            const builds = BuildImage.builds(read);
            const manifests = await Promise.all(
                builds.map(async (build) => [build, await store.get(build)] as const),
            );
            const own = manifests.flatMap(([build, manifest]) =>
                BuildManifest.isPackage(manifest) &&
                !this.distribution.builtins.has(BuildManifest.package(manifest).id)
                    ? [build]
                    : [],
            );

            // read their descriptions and the root package identifier
            const descriptions = (
                await Promise.all(
                    own.map(async (build) => ObjectDescription.read(await store.contents(build))),
                )
            ).flat();
            const root = BuildManifest.package(await store.get(read.root)).id;

            return { root, descriptions };
        });
    }

    /** Add the described types of other packages that some types of an image refer to. */
    async referenced(
        image: Digest,
        own: readonly ObjectDescription[],
        store: Pick<BuildStore, "image" | "get" | "contents">,
    ): Promise<ObjectDescription[]> {
        // start from the image's own types
        const described = new Map<string, ObjectDescription>();
        const types = new Map(own.map((each) => [ObjectDescription.key(each), each] as const));

        // add the referenced types until none is missing
        const pool = ObjectTypePool.of(ENGINE_TYPES);
        const read = new Set<PackageId>();
        let found: readonly ObjectDescription[] = own;
        while (found.length > 0) {
            // read the types of the image's builds once one is missing
            const missing = pool.missing([...types.values()]);
            if (missing.length > 0 && described.size === 0) {
                const { descriptions } = await this.#readImageObjects(image, store);
                for (const each of descriptions) {
                    described.set(ObjectDescription.key(each), each);
                }
            }

            // read the shipped releases of the other packages
            const packages = new Set(
                missing
                    .filter((each) => !described.has(ObjectTypeReference.key(each)))
                    .map((each) => each.packageId),
            );
            for (const packageId of packages) {
                const shipped = this.distribution.release(packageId);
                if (shipped !== undefined && !read.has(packageId)) {
                    const { root } = await this.store.image(shipped.image);
                    const contents = await this.store.contents(root);
                    for (const each of await ObjectDescription.read(contents)) {
                        described.set(ObjectDescription.key(each), each);
                    }
                }
                read.add(packageId);
            }

            // add the referenced types
            found = missing.flatMap((each) => described.get(ObjectTypeReference.key(each)) ?? []);
            for (const each of found) {
                types.set(ObjectDescription.key(each), each);
            }
        }

        return [...types.values()];
    }

    /** Declare an image's root types once per outside resolution, absent while any is unknown. */
    async types(
        image: Digest,
        resolve: (reference: ObjectTypeReference) => KnownDeclaration | undefined,
    ): Promise<readonly ObjectType[] | undefined> {
        // read the image's cached object descriptions
        const { root, descriptions: described } = await this.#readImageObjects(image, this.store);

        // resolve outside references, waiting while any is unknown
        const missing = ObjectTypePool.of(KNOWN_TYPES).missing(described);
        const outside = missing.map((reference) => resolve(reference));
        if (outside.some((each) => each === undefined)) {
            return undefined;
        }
        const resolved = outside.filter((each) => each !== undefined);

        // key by the image and outside type versions
        const key = [
            image,
            ...resolved
                .map(
                    (each) =>
                        `${ObjectTypeReference.key(each.typeReference)} ${each.package.version}`,
                )
                .toSorted(),
        ].join("\n");

        // take the types declared before, else declare them once per key
        const kept = this.#types.get(key);
        if (kept !== undefined) {
            this.#types.count("hit");
        }
        const declared =
            kept ??
            (await this.#options.scope.span("destack.machine.types", {}, () => {
                const pool = ObjectTypePool.of([...KNOWN_TYPES, ...resolved]);

                return this.#types.take(key, () => pool.declare(described));
            }));

        return declared.filter((type) => type.package.id === root);
    }

    /** Read a release's version and image at its registry once, as neither ever changes. */
    readRelease(
        home: Identifier<"space">,
        id: Identifier<"release">,
    ): Promise<Pick<Release, "version" | "image">> {
        return this.#versions.load(`${home} ${id}`, async () => {
            // read the release at its home as the machine
            const session = await this.#options.session();
            const registry = session.client(registryPackage, {
                partition: home,
                url: this.#options.directory,
            });
            const { version, image } = await registry.release.get({ scope: home, id });

            return { version, image };
        });
    }

    /** Find the release a version or channel selects at its registry, none if unpublished. */
    async release(
        packageId: PackageId,
        source: Exclude<ReleaseSource, { readonly kind: "distribution" }>,
    ): Promise<Release | undefined> {
        // locate the publisher's home
        const publisher = await this.#options.directory.owner(packageObject, packageId);
        if (publisher === undefined) {
            return undefined;
        }
        const home = Account.home(publisher);

        // look up the selected release at the home
        const session = await this.#options.session();
        const registry = session.client(registryPackage, {
            partition: home,
            url: this.#options.directory,
        });

        return await Release.find(registry, home, packageId, source).catch((error: unknown) => {
            if (Failure.of(error).reason === "RELEASE_NOT_FOUND") {
                return undefined;
            }
            throw error;
        });
    }
}
