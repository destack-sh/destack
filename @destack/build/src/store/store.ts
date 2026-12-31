import { Cache, type Environment, Pipe, waitAborted } from "@destack/environment";
import { Digest, found, present, schema, type Version } from "@destack/schema";
import type { BlobStorage } from "@destack/resource";
import { ResourceError } from "@destack/resource/error";
import {
    and,
    defineDatabase,
    eq,
    inArray,
    isNull,
    or,
    type SQLWrapper,
    BLOB_TABLES,
} from "@destack/db";
import type { BlobLease, BlobStore, DatabaseConnection } from "@destack/db/database";
import { type DependencyRelease, graph, type PackageId } from "@destack/package";
import { PackageFile } from "@destack/package/file";
import {
    BuildLayer,
    BuildFileCache,
    type BuildListKind,
    BuildReader,
    BuildImage,
    MANIFEST_PATH,
    BuildManifest,
} from "@destack/package/manifest";
import type { Runtime } from "@destack/package/runtime";
import { BuildError } from "../error/index.ts";
import { BuildBundle, type BuildBundleRuntime } from "../bundle/bundle.ts";
import { TarballEntry } from "@destack/package/archive";
import { comparePath } from "../build/serialization.ts";
import { BuildCache, CACHE_ROOT_PREFIX } from "../cache/cache.ts";
import { BuildAttachment, type BuildPull, BuildObject } from "./object.ts";
import { BuildOrigin } from "./origin.ts";
import { TelemetryScope } from "@destack/telemetry";
import {
    BUILD_STORE_TABLES,
    buildCache,
    buildManifest,
    buildOutput,
    buildReference,
    buildAttachment,
    buildRoot,
} from "./table.ts";

/**
 * The manifests a store keeps parsed, the least recently used dropped first.
 *
 * A large package's manifest parses to about 300 KB with its outputs' file lists,
 * so 16 stays within about 5 MB inside a 128 MB isolate.
 */
const MANIFESTS = 16;

/** The rows one statement binds: 500, far under SQLite's 32,766 parameters at two columns. */
export const BATCH_ROWS = 500;

/** The path prefix a build's module graph files are attached at, each by its module's path. */
const GRAPH_PREFIX = "graph/";

/** The path prefix a build's source map files are attached at, each by its generated path. */
const MAP_PREFIX = "map/";

/** The most bytes one upload sends: 64 MiB, under the 100 MB request body limit of Workers. */
export const MAX_WRITE_BYTES = 64 * 1024 * 1024;

/** The most bytes a write buffers into one pack, and a file's part: 2 MiB. */
export const PACK_BYTES = 2 * 1024 * 1024;

/** Where a blob lies, with its byte count: in the layer, a pooled build's tree, or a pack. */
export type BlobLocation =
    | { readonly kind: "layered"; readonly size: number }
    | { readonly kind: "pooled"; readonly path: string; readonly size: number }
    | ({ readonly kind: "packed" } & Awaited<ReturnType<BlobStore["placements"]>>[number]);

/** A file sent in parts, as a transfer sends it: its size and its parts' digests in order. */
export const FileParts = Object.assign(
    schema.object({
        /** The file's size in bytes. */
        size: schema.number().int().nonnegative(),
        /** The digests of its parts, each a pack's bytes but the last. */
        parts: schema.array(Digest).min(1),
    }),
    {
        /** Encode a file's parts as the record bytes a transfer sends. */
        bytes(parts: FileParts): Uint8Array<ArrayBuffer> {
            return new TextEncoder().encode(JSON.stringify(FileParts.parse(parts)));
        },
    },
);
/** A file sent in parts. */
export type FileParts = schema.Infer<typeof FileParts>;

/** The package a build is of and the releases it requires. */
export type BuildRequirements = Pick<BuildManifest, "package" | "requires">;

/** A cache key's build, and how the cache answered: stored, built now, or joined. */
/** An object with its bytes, as a store packs it. */
interface StoredObject {
    /** What the object is. */
    readonly kind: BuildObject["kind"];
    /** The object's digest. */
    readonly digest: Digest;
    /** The object's bytes. */
    readonly bytes: Uint8Array<ArrayBuffer>;
}

/** The blobs a store stores builds in, and the environment it runs in. */
export interface BuildStoreOptions<StoreEnvironment, Storage extends BlobStorage> {
    /** The partition's blobs, whose database declares the store's tables beside its own. */
    readonly blobs: BlobStore<Storage>;
    /** The crypto digesting files and the clock of leases. */
    readonly environment: StoreEnvironment;
    /** The read-only builds the store reads in place, such as a machine's distribution. */
    readonly layer?: BuildLayer;
    /** How long a stored build lasts unless a root or a use retains it, by default the blobs'. */
    readonly leaseMilliseconds?: number;
    /** The stores read through, in order, for builds, images and files this store lacks. */
    readonly sources?: readonly BuildStore[];
    /** Pull a package's build whole with its attachments when a file or its graph is missing. */
    readonly pull?: (packageId: PackageId, build: Digest) => Promise<void>;
}

/** Locate some files: absent unless the store has each, else the layer holding any it lacks. */
type FileLocator = (files: readonly PackageFile[]) => { readonly layer: Digest | null } | undefined;

/** A build's stored manifest bytes and the manifest read from them. */
interface StoredManifest {
    /** The bytes, addressed by the build's digest. */
    readonly bytes: Uint8Array<ArrayBuffer>;
    /** The manifest the bytes hold, in the current format. */
    readonly manifest: BuildManifest;
}

/** Immutable package builds in a partition's blobs, kept while any of its rows references them. */
export class BuildStore<
    StoreEnvironment extends Pick<Environment, "crypto" | "clock" | "telemetry"> = Pick<
        Environment,
        "crypto" | "clock" | "telemetry"
    >,
    Storage extends BlobStorage = BlobStorage,
> {
    /** The database of a standalone store, such as a toolchain's on its machine's disk. */
    static readonly database = defineDatabase({
        name: "builds",
        tables: [...BUILD_STORE_TABLES, ...BLOB_TABLES],
    });

    /** The partition's blobs: the builds' files and manifests. */
    readonly blobs: BlobStore<Storage>;
    /** The crypto and clock the store digests and expires with. */
    readonly environment: StoreEnvironment;
    /** The values its readers read, by content, shared with its first source or its layer. */
    readonly fileCache: BuildFileCache;
    /** The manifest bytes of recently read builds, by digest. */
    readonly #manifests: Cache<Promise<StoredManifest>>;
    /** The source keeping each build of an image read through it, which keeps the image whole. */
    readonly #located = new Map<Digest, BuildStore>();
    /** The images read so far, by digest, as images never change. */
    readonly #images = new Map<Digest, Promise<BuildImage>>();
    /** The bundles read so far, by image or platform and runtime, as bundles never change. */
    readonly #bundles = new Map<string, Promise<BuildBundle>>();
    /** The content of each build digested so far, by digest, as builds never change. */
    readonly #contents = new Map<Digest, Promise<Digest>>();
    /** What the builds of the images read so far require, by image, as images never change. */
    readonly #requirements = new Map<Digest, Promise<readonly BuildRequirements[]>>();
    /** The builds in flight to the store, by manifest digest, each stored once. */
    readonly #putting = new Map<Digest, Promise<Digest>>();
    /** The read-only builds the store reads in place. */
    readonly layer: BuildLayer;
    /** How long a stored build lasts before a root or a use retains it, in milliseconds. */
    readonly leaseMilliseconds: number;
    /** The stores read through, in order, for builds, images and files this store lacks. */
    readonly sources: readonly BuildStore[];
    /** Pull a package's build whole when a part is missing, absent where every build is whole. */
    readonly #pullRemote: BuildStoreOptions<StoreEnvironment, Storage>["pull"];
    /** The spans and durations of the store's verbs. */
    readonly scope: TelemetryScope;
    /** The cache of builds and derived files by key, retaining what each entry references. */
    readonly cache: BuildCache;

    /** Store builds in a partition's blobs, reading some read-only builds in place. */
    constructor(options: BuildStoreOptions<StoreEnvironment, Storage>) {
        // take the blobs, the environment, the layer and the lease
        this.blobs = options.blobs;
        this.environment = options.environment;
        this.layer = options.layer ?? BuildLayer.empty(options.environment.telemetry);
        this.leaseMilliseconds = options.leaseMilliseconds ?? options.blobs.leaseMilliseconds;
        this.sources = options.sources ?? [];
        this.fileCache = this.sources[0]?.fileCache ?? this.layer.fileCache;
        this.#pullRemote = options.pull;
        this.scope = TelemetryScope.of(import.meta.destack.package, options.environment.telemetry);
        this.#manifests = new Cache({
            name: "build_manifest",
            capacity: MANIFESTS,
            telemetry: options.environment.telemetry,
        });
        this.cache = new BuildCache(this);
    }

    /** Read when a lease taken now ends. */
    get #leasedUntil(): number {
        return this.environment.clock.now() + this.leaseMilliseconds;
    }

    /** Read the unlocked lease a put takes now. */
    get #lease(): BlobLease {
        return { until: this.#leasedUntil, isLocked: false };
    }

    /** The partition's database with the store's index. */
    get database(): DatabaseConnection {
        return this.blobs.database;
    }

    /** Store each missing file of a build, then its manifest, returning the manifest's digest. */
    put(source: BuildReader, signal?: AbortSignal): Promise<Digest> {
        return this.scope.span("destack.build.put", {}, () =>
            this.store(
                source,
                async (files) => {
                    await this.blobs.put(
                        files.map((file) => ({
                            digest: file.digest,
                            size: file.size,
                            open: () => source.stream(file.path),
                        })),
                        this.#lease,
                    );
                },
                signal,
            ),
        );
    }

    /** Store a build, writing the files the store lacks with a write, joining one in flight. */
    protected async store(
        source: BuildReader,
        write: (files: readonly PackageFile[]) => Promise<void>,
        signal?: AbortSignal,
    ): Promise<Digest> {
        // join the storing of the build in flight, or begin it, forgetting it once it settles
        signal?.throwIfAborted();
        const digest = await source.digest();
        let storing = this.#putting.get(digest);
        if (storing === undefined) {
            storing = this.#storeOnce(source, digest, write);
            this.#putting.set(digest, storing);
            const forget = () => this.#putting.delete(digest);
            void storing.then(forget, forget);
        }

        // wait for it under this caller's own signal, the storing going on for the others
        return await (signal === undefined
            ? storing
            : Promise.race([
                  storing,
                  waitAborted(signal).then(() => {
                      throw signal.reason;
                  }),
              ]));
    }

    /** Store a build unless the store has it, under no single caller's signal. */
    async #storeOnce(
        source: BuildReader,
        digest: Digest,
        write: (files: readonly PackageFile[]) => Promise<void>,
    ): Promise<Digest> {
        return (await this.contains(digest))
            ? digest
            : await this.#storeFiles(source, digest, source.bytes, write);
    }

    /** Store a build's missing files, then its manifest and record. */
    async #storeFiles(
        source: BuildReader,
        digest: Digest,
        bytes: Uint8Array<ArrayBuffer>,
        write: (files: readonly PackageFile[]) => Promise<void>,
    ): Promise<Digest> {
        // lease the build's blobs, refusing reserved and duplicate file paths
        const list = await source.references();
        requireDistinctPaths(list);
        const files = distinctFiles(list);
        const leased = await this.blobs.lease(
            [digest, ...files.map((file) => file.digest)],
            this.#leasedUntil,
        );

        // store the missing files at once, then the manifest
        await write(files.filter((file) => !leased.has(file.digest)));
        await this.#write(digest, bytes);

        // record the build with its files
        const referenced = files.map((file) => file.digest);
        await this.database.transaction((transaction) =>
            BuildStore.#recordManifest(transaction, digest, bytes.byteLength, referenced, null),
        );

        return digest;
    }

    /** Report whether the store has a build, recorded once every blob it references is stored. */
    async contains(digest: Digest): Promise<boolean> {
        return (await this.#recorded(digest))?.isComplete === true;
    }

    /** Find the store a root is pulled into for some runtimes: this one, else the first source. */
    async storeOf(
        root: Pick<BuildObject, "kind" | "digest">,
        runtimes: readonly Runtime[] | "all" = "all",
    ): Promise<BuildStore | undefined> {
        // take this store when the root is pulled into it
        if (await this.isLoadable(root, runtimes)) {
            return this;
        }

        // ask each source in order
        for (const source of this.sources) {
            const keeper = await source.storeOf(root, runtimes);
            if (keeper !== undefined) {
                return keeper;
            }
        }

        return undefined;
    }

    /** Report whether runtimes load a root from here: whole, or the outputs they load. */
    async isLoadable(
        root: Pick<BuildObject, "kind" | "digest">,
        runtimes: readonly Runtime[] | "all",
    ): Promise<boolean> {
        // refuse an image that lacks files of its bundles
        if (root.kind === "image" && !(await this.#hasBundles(root.digest))) {
            return false;
        }

        // take a whole root, and refuse a root the store lacks or one asked whole
        if (await this.contains(root.digest)) {
            return true;
        } else if (runtimes === "all" || (await this.#head(root.digest)) === undefined) {
            return false;
        }

        // require the manifest of each build it lists outside the layer
        const image = root.kind === "image" ? await this.image(root.digest) : undefined;
        const builds = (image === undefined ? [root.digest] : BuildImage.builds(image)).filter(
            (build) => !this.#isShipped(build, runtimes),
        );
        const heads = await this.findHeads(builds);
        if (heads.size < builds.length) {
            return false;
        }
        const opened = await this.readers(builds, ["exports"]);

        // require each runtime's outputs of the root and of the builds it loads
        const stored = async (build: Digest, runtime: Runtime) =>
            this.#isShipped(build, runtimes) ||
            (await this.#hasOutputs(
                build,
                present(opened.get(build), `build ${build} of image ${root.digest}`),
                runtime,
            ));
        const first = image?.root ?? root.digest;
        for (const runtime of runtimes) {
            if (!(await stored(first, runtime))) {
                return false;
            }

            // walk only builds whose outputs a pull wrote
            const loaded =
                image === undefined
                    ? new Set([root.digest])
                    : await BuildBundle.loads(image, runtime, async (build) =>
                          (await stored(build, runtime))
                              ? (opened.get(build) ?? (await this.find(build)))
                              : undefined,
                      );
            for (const build of loaded) {
                if (build !== first && !(await stored(build, runtime))) {
                    return false;
                }
            }
        }

        return true;
    }

    /** Report whether each bundle attached to an image here has all its files attached. */
    async #hasBundles(image: Digest): Promise<boolean> {
        // allow an image that the layer ships
        if (this.layer.head(image) !== undefined) {
            return true;
        }

        // list the files attached here, which are stored as long as they are attached
        const attached = await this.database
            .select({ path: buildAttachment.path, digest: buildAttachment.digest })
            .from(buildAttachment)
            .where(eq(buildAttachment.subject, image));
        const paths = new Set(attached.map((file) => file.path));

        // require each file a bundle lists
        const manifests = attached.filter((file) => BuildBundle.isManifestPath(file.path));
        const listed = await Promise.all(
            manifests.map((file) => this.#bundlePaths(file.path, file.digest)),
        );

        return listed.flat().every((path) => paths.has(path));
    }

    /** List the paths a bundle attaches its files at, none for a bundle in another format. */
    async #bundlePaths(path: string, digest: Digest): Promise<string[]> {
        try {
            const bundle = await this.#bundle(digest, () => BuildBundle.read(digest, this));

            return bundle.paths(path);
        } catch (error) {
            // leave a bundle in another format to its reader
            if (BuildError.is(error, "BUNDLE_UNSUPPORTED")) {
                return [];
            }
            throw error;
        }
    }

    /** Report whether the layer has what runtimes run of a build, which is all of one it ships. */
    #isShipped(build: Digest, runtimes: readonly Runtime[] | "all"): boolean {
        return runtimes !== "all" && this.layer.head(build) !== undefined;
    }

    /** Report whether every output of a runtime a build lists lies here. */
    async #hasOutputs(build: Digest, reader: BuildReader, runtime: Runtime): Promise<boolean> {
        // check each output of the runtime
        const outputs = Object.entries(reader.manifest.outputs);
        const named = outputs.filter(([, output]) => output.runtime === runtime);
        const held = await Promise.all(named.map(([name]) => this.containsOutput(build, name)));

        return held.every(Boolean);
    }

    /** Report whether a blob lies here or in a source. */
    async #isReadable(digest: Digest): Promise<boolean> {
        const isHere = (await this.locate([digest])).has(digest);

        return isHere || (await this.#sourceOf(digest)) !== undefined;
    }

    /** Find the first source storing a blob this store lacks, through its own sources too. */
    async #sourceOf(digest: Digest): Promise<BuildStore | undefined> {
        for (const source of this.sources) {
            const [isStored] = await source.has([digest]);
            const storing = isStored === true ? source : await source.#sourceOf(digest);
            if (storing !== undefined) {
                return storing;
            }
        }

        return undefined;
    }

    /** Report whether the store has an output of a build: the whole build, or that output. */
    async containsOutput(digest: Digest, output: string): Promise<boolean> {
        // take a whole build as containing each output
        if (await this.contains(digest)) {
            return true;
        }

        return await this.#hasOutput(digest, output);
    }

    /** Report whether a pull stored an output of a build, or of an image a runtime loads. */
    async #hasOutput(digest: Digest, output: string): Promise<boolean> {
        // find its row over the mounted layer
        const [row] = await this.database
            .select({ name: buildOutput.name })
            .from(buildOutput)
            .where(
                and(
                    eq(buildOutput.manifest, digest),
                    eq(buildOutput.name, output),
                    this.#isLayerMounted(buildOutput.layer),
                ),
            )
            .limit(1);

        return row !== undefined;
    }

    /** Report which of some blobs the store has, one flag per digest, its layer's among them. */
    async has(digests: readonly Digest[]): Promise<boolean[]> {
        const located = await this.locate(digests);

        return digests.map((digest) => located.has(digest));
    }

    /** Read the byte counts of the blobs the store has, its layer's among them, in one lookup. */
    async sizes(digests: readonly Digest[]): Promise<Map<Digest, number>> {
        const located = await this.locate(digests);

        return new Map([...located].map(([digest, location]) => [digest, location.size]));
    }

    /** Tell which objects lie here complete, manifests and images only once recorded complete. */
    async complete(objects: readonly Pick<BuildObject, "kind" | "digest">[]): Promise<boolean[]> {
        // locate the bytes, and read the stored manifests' and images' records a batch at a time
        const located = await this.locate(objects.map((object) => object.digest));
        const stored = objects
            .filter((object) => object.kind !== "file" && located.has(object.digest))
            .map((object) => object.digest);
        const recorded = new Set<Digest>();
        for (let start = 0; start < stored.length; start += BATCH_ROWS) {
            const records = await this.database
                .select({
                    digest: buildManifest.digest,
                    isComplete: buildManifest.isComplete,
                    layer: buildManifest.layer,
                })
                .from(buildManifest)
                .where(inArray(buildManifest.digest, stored.slice(start, start + BATCH_ROWS)));

            // note the records complete here
            for (const record of records) {
                if (record.isComplete && this.#isMounted(record.layer)) {
                    recorded.add(record.digest);
                }
            }
        }

        // have a file whose bytes lie here, and a manifest or image the layer ships or the store recorded
        return objects.map(
            ({ kind, digest }) =>
                located.has(digest) &&
                (kind === "file" || this.layer.head(digest) !== undefined || recorded.has(digest)),
        );
    }

    /** Read objects as tarball entries, in the order given. */
    async *read(
        objects: readonly Pick<BuildObject, "kind" | "digest">[],
    ): AsyncIterable<TarballEntry> {
        // locate every object here at once, and describe manifests and images for source fallbacks
        const [located, heads] = await Promise.all([
            this.locate(objects.map((object) => object.digest)),
            this.heads(
                objects.filter((object) => object.kind !== "file").map((object) => object.digest),
            ),
        ]);
        let run: { kind: BlobLocation["kind"]; items: Pick<BuildObject, "kind" | "digest">[] } = {
            kind: "packed",
            items: [],
        };
        const flush = (): Iterable<TarballEntry> | AsyncIterable<TarballEntry> =>
            run.items.length === 0 ? [] : this.#run(run.kind, run.items, located);
        for (const object of objects) {
            const location = located.get(object.digest);

            // gather objects that lie alike into one batch
            if (location !== undefined) {
                if (run.kind !== location.kind) {
                    yield* flush();
                    run = { kind: location.kind, items: [] };
                }
                run.items.push(object);
                continue;
            }
            yield* flush();
            run = { kind: "packed", items: [] };

            // refuse a missing file
            if (object.kind === "file") {
                throw BuildError.of("BLOB_NOT_FOUND", `package file '${object.digest}' not found`);
            }

            // stream a manifest or image from its source when not stored here
            const head = found(heads, object.digest);
            yield { path: BuildObject.path(object), size: head.size, body: this.#stream(head) };
        }
        yield* flush();
    }

    /** Read a run of objects that lie alike in order as tarball entries. */
    #run(
        kind: BlobLocation["kind"],
        items: readonly Pick<BuildObject, "kind" | "digest">[],
        located: ReadonlyMap<Digest, BlobLocation>,
    ): AsyncIterable<TarballEntry> {
        // read packed objects in one batch
        if (kind === "packed") {
            return this.#batch(items);
        }
        // read layered objects from the layer
        else if (kind === "layered") {
            return this.#layered(items);
        }
        // read pooled objects from their builds' trees
        else {
            return this.#pooled(items, located);
        }
    }

    /** Read pooled objects one after another from their builds' trees as tarball entries. */
    async *#pooled(
        items: readonly Pick<BuildObject, "kind" | "digest">[],
        located: ReadonlyMap<Digest, BlobLocation>,
    ): AsyncIterable<TarballEntry> {
        for (const item of items) {
            const location = found(located, item.digest);
            const body = BuildStore.#readable(this.#bytes(item.digest, location));
            yield { path: BuildObject.path(item), size: location.size, body };
        }
    }

    /** Read layered objects in order as tarball entries. */
    async *#layered(
        items: readonly Pick<BuildObject, "kind" | "digest">[],
    ): AsyncIterable<TarballEntry> {
        for await (const { kind, digest, bytes } of this.#readLayered(items)) {
            const body = new ReadableStream<Uint8Array>({
                start(controller) {
                    controller.enqueue(bytes);
                    controller.close();
                },
            });
            yield { path: BuildObject.path({ kind, digest }), size: bytes.byteLength, body };
        }
    }

    /** Read layered objects one after another, as small file reads run fastest in sequence. */
    async *#readLayered(
        objects: readonly Pick<BuildObject, "kind" | "digest">[],
    ): AsyncIterable<StoredObject> {
        for (const object of objects) {
            const bytes = await present(
                this.layer.read(object.digest),
                `the layered blob ${object.digest}`,
            );
            yield { kind: object.kind, digest: object.digest, bytes };
        }
    }

    /** Read packed objects in one batch of their blobs, as tarball entries in order. */
    async *#batch(
        items: readonly Pick<BuildObject, "kind" | "digest">[],
    ): AsyncIterable<TarballEntry> {
        let index = 0;
        for await (const { size, body } of this.blobs.batch(items.map((item) => item.digest))) {
            const item = present(items[index], `batched object ${index}`);
            index += 1;
            yield { path: BuildObject.path(item), size, body };
        }
    }

    /** Write the objects of an origin, recording the manifests and images once all have arrived. */
    write(entries: AsyncIterable<TarballEntry>, origin: BuildOrigin): Promise<void> {
        return this.scope.span("destack.build.write", {}, () =>
            this.#pack(this.#parsed(entries), "verify", origin),
        );
    }

    /** Read what a root reaches and the caller lacks, as tarball entries. */
    async *closure(
        root: BuildPull["has"][number],
        { runtimes, has }: BuildPull,
    ): AsyncIterable<TarballEntry> {
        // list what the caller already has, leaving out roots this store lacks
        const rootBuilds =
            root.kind === "image"
                ? new Set(BuildImage.builds(await this.image(root.digest)))
                : new Set([root.digest]);
        const known = new Set<Digest>();
        const builds = new Set<Digest>();
        const candidates: BuildPull["has"][number][] = [];
        for (const each of has) {
            // record file hints directly
            if (each.kind === "file") {
                known.add(each.digest);
            }
            // record manifest hints inside root during full pulls without reading their files
            else if (runtimes === "all" && each.kind === "manifest") {
                if (rootBuilds.has(each.digest)) {
                    known.add(each.digest);
                    builds.add(each.digest);
                }
            }
            // collect other roots to check and walk in one batch
            else {
                candidates.push(each);
            }
        }
        if (candidates.length > 0) {
            const existing = await this.findHeads(candidates.map((each) => each.digest));
            const knownRoots = candidates.filter((each) => existing.has(each.digest));
            if (knownRoots.length > 0) {
                const reached = await this.#reached(knownRoots, runtimes, builds);
                for (const { kind, digest } of [...knownRoots, ...reached]) {
                    known.add(digest);
                    if (kind === "manifest") {
                        builds.add(digest);
                    }
                }
            }
        }

        // list the root's objects, and all its attachments whether or not it has their files
        const objects = await this.#reached([root], runtimes, builds);
        const attachments = (await this.attachments(root.digest)).map((file) => ({
            subject: root.digest,
            file,
        }));

        // list the files it lacks
        const digests = [
            ...objects.filter(({ kind }) => kind === "file").map(({ digest }) => digest),
            ...attachments.map(({ file }) => file.digest),
        ];
        const files = [...new Set(digests)].filter((digest) => !known.has(digest));
        const records = objects.filter(
            ({ kind, digest }) =>
                kind !== "file" &&
                (!known.has(digest) || (digest === root.digest && attachments.length > 0)),
        );
        if (
            attachments.length > 0 &&
            root.kind === "manifest" &&
            !records.some((record) => record.digest === root.digest)
        ) {
            const head = present(await this.#head(root.digest), `the head of ${root.digest}`);
            records.push({ kind: "manifest", digest: root.digest, size: head.size });
        }

        // refuse a missing file before the first entry
        const stored = await this.has(files);
        const missing = files.find((_file, index) => stored[index] !== true);
        if (missing !== undefined) {
            throw BuildError.of("BLOB_NOT_FOUND", `package file '${missing}' not found`);
        }

        // send the files before the manifests and images that refer to them
        yield* this.read(files.map((digest) => ({ kind: "file", digest })));
        yield* this.read(records.filter(({ kind }) => kind === "manifest"));
        yield* BuildObject.attachments(attachments, this.environment.crypto);
        yield* this.read(records.filter(({ kind }) => kind === "image"));
    }

    /** List the objects some runtimes need of roots, leaving out the builds the caller has. */
    #reached(
        roots: readonly Pick<BuildObject, "kind" | "digest">[],
        runtimes: BuildPull["runtimes"],
        builds: ReadonlySet<Digest>,
    ): Promise<BuildObject[]> {
        if (runtimes === "all") {
            return BuildObject.of(this, roots, builds);
        }
        const store = {
            image: (digest: Digest) => this.image(digest),
            readers: (digests: readonly Digest[], lists?: readonly BuildListKind[]) =>
                this.readers(digests, lists),
            heads: (digests: readonly Digest[]) => this.heads(digests),
            isShipped: (build: Digest) => builds.has(build),
        };

        return BuildObject.runtime(store, roots, runtimes);
    }

    /** Store files in packs up to the write limit, then record the manifests and images. */
    async #pack(
        objects: AsyncIterable<StoredObject>,
        digests: "verify" | "trust",
        origin: BuildOrigin,
        root?: Pick<BuildObject, "kind" | "digest">,
    ): Promise<void> {
        // store the files as they arrive, and keep the manifests, images and attachments
        let gathered: StoredObject[] = [];
        let size = 0;
        const subjects: StoredObject[] = [];
        const attachments: StoredObject[] = [];
        const flush = async () => {
            await this.#writePack(gathered, digests);
            gathered = [];
            size = 0;
        };
        for await (const object of objects) {
            // join a file's parts once the packs holding them are stored
            if (object.kind === "parts") {
                await flush();
                await this.#join(object);
            }
            // keep an attachment
            else if (object.kind === "attachment") {
                attachments.push(object);
            }
            // keep a manifest or an image
            else if (BuildObject.isSubject(object)) {
                subjects.push(object);
            }
            // write the pack before a file that would take it past the limit, then gather it
            else {
                if (gathered.length > 0 && size + object.bytes.byteLength > PACK_BYTES) {
                    await flush();
                }
                gathered.push(object);
                size += object.bytes.byteLength;
            }
        }
        await flush();

        // verify the bytes, then refuse builds or attachments of another origin
        if (digests === "verify") {
            await this.#verify([...subjects, ...attachments]);
        }
        if (root !== undefined) {
            await this.#requireOrigin(root, subjects, origin);
        }
        const attached = await this.#readAttachments(attachments, subjects, origin);

        // store the manifests and images in packs, then record them last with all they have
        for (const object of subjects) {
            if (gathered.length > 0 && size + object.bytes.byteLength > PACK_BYTES) {
                await flush();
            }
            gathered.push(object);
            size += object.bytes.byteLength;
        }
        await flush();
        await this.#attachAll(attached);
        await this.#recordObjects(
            subjects,
            new Map(subjects.map(({ digest, bytes }) => [digest, bytes])),
        );
    }

    /** Write the blobs of one pack, verifying those that the store has. */
    async #writePack(blobs: readonly StoredObject[], digests: "verify" | "trust"): Promise<void> {
        // verify the bytes sent for blobs the store has
        if (blobs.length === 0) {
            return;
        }
        if (digests === "verify") {
            const placed = await this.blobs.placements(blobs.map((object) => object.digest));
            const stored = new Set(placed.map(({ digest }) => digest));
            await this.#verify(blobs.filter((object) => stored.has(object.digest)));
        }

        // store the pack
        try {
            await this.#put(blobs);
        } catch (error: unknown) {
            if (ResourceError.is(error, "DIGEST_INVALID")) {
                throw BuildError.of("DIGEST_INVALID", error.message, { cause: error });
            }
            throw error;
        }
    }

    /** List the files attached to each build or image, refusing those of another origin. */
    async #readAttachments(
        attachments: readonly StoredObject[],
        subjects: readonly StoredObject[],
        origin: BuildOrigin,
    ): Promise<ReadonlyMap<Digest, readonly PackageFile[]>> {
        // refuse a file attached to what did not arrive
        const buffers = new Map(subjects.map((object) => [object.digest, object]));
        const read = attachments.map(({ bytes }) => BuildAttachment.parse(BuildStore.#json(bytes)));
        const stray = read.find(({ subject }) => !buffers.has(subject));
        if (stray !== undefined) {
            throw BuildError.of(
                "OBJECT_INVALID",
                `attachment '${stray.file.path}' of '${stray.subject}' is invalid: must arrive with its build or image`,
            );
        }

        // require the origin of the root build of each
        const attached = Map.groupBy(read, ({ subject }) => subject);
        for (const subject of attached.keys()) {
            const { kind, bytes } = found(buffers, subject);
            const root =
                kind === "image" ? BuildImage.parse(BuildStore.#json(bytes)).root : subject;
            const sent = buffers.get(root);
            origin.require(
                sent === undefined ? await this.get(root) : BuildStore.#manifest(root, sent.bytes),
            );
        }

        return new Map(
            [...attached].map(([subject, each]) => [subject, each.map(({ file }) => file)]),
        );
    }

    /** Join a file's uploaded parts into its blob, verified against its digest. */
    async #join(object: StoredObject): Promise<void> {
        // refuse a file whose parts did not all arrive
        const { size, parts } = FileParts.parse(BuildStore.#json(object.bytes));
        const stored = await this.blobs.lease(parts, this.#leasedUntil);
        const missing = parts.find((part) => !stored.has(part));
        if (missing !== undefined) {
            throw BuildError.of(
                "OBJECT_INVALID",
                `file '${object.digest}' is invalid: its part '${missing}' was not uploaded`,
            );
        }

        // stream its parts in order into its blob
        const { blobs } = this;
        const open = async () =>
            (async function* () {
                for (const part of parts) {
                    yield* blobs.read(part);
                }
            })();
        await this.blobs.put([{ digest: object.digest, size, open }], this.#lease);
    }

    /** Read uploaded objects, streaming each file past a pack into its own blob. */
    async *#parsed(entries: AsyncIterable<TarballEntry>): AsyncIterable<StoredObject> {
        for await (const entry of entries) {
            // stream a file past a pack into its own verified blob
            const object = BuildObject.parse(entry.path);
            if (object.kind === "file" && entry.size > PACK_BYTES) {
                const upload = {
                    digest: object.digest,
                    size: entry.size,
                    open: async () => entry.body,
                };
                await this.blobs.put([upload], this.#lease);
            }
            // refuse another object past the upload limit
            else if (entry.size > MAX_WRITE_BYTES) {
                throw BuildError.of(
                    "OBJECT_INVALID",
                    `object '${object.digest}' is invalid: exceeds ${MAX_WRITE_BYTES} bytes`,
                );
            }
            // read it into the pack
            else {
                yield {
                    kind: object.kind,
                    digest: object.digest,
                    bytes: await TarballEntry.bytes(entry),
                };
            }
        }
    }

    /** Require the origin of a pulled root from the arriving subjects or stored manifest. */
    async #requireOrigin(
        root: Pick<BuildObject, "kind" | "digest">,
        subjects: readonly StoredObject[],
        origin: BuildOrigin,
    ): Promise<void> {
        // resolve the root build's manifest from arriving subjects when present
        const buffers = new Map(subjects.map((object) => [object.digest, object]));
        const arrived = buffers.get(root.digest);
        if (arrived === undefined) {
            return;
        }
        const build =
            root.kind === "image"
                ? BuildImage.parse(BuildStore.#json(arrived.bytes)).root
                : root.digest;
        const manifest = buffers.get(build);
        origin.require(
            manifest === undefined
                ? await this.get(build)
                : BuildStore.#manifest(build, manifest.bytes),
        );
    }

    /** Pull a root's objects and attachments from another store in one closure read. */
    pull(
        source: Pick<BuildStore, "closure">,
        root: BuildPull["has"][number],
        runtimes: readonly Runtime[] | "all",
        origin: BuildOrigin,
        has: BuildPull["has"] = [],
    ): Promise<void> {
        return this.scope.span("destack.build.pull", {}, async () => {
            // require the origin of a known root before reading from the source
            const isShipped = this.layer.head(root.digest) !== undefined;
            const isKnown = (await this.#head(root.digest)) !== undefined;
            if (isKnown) {
                const build =
                    root.kind === "image" ? (await this.image(root.digest)).root : root.digest;
                origin.require(await this.get(build));
            }

            // skip reading a shipped root that already holds every requested runtime
            const isComplete = await this.#isPulled(root, runtimes, isKnown);
            let read = 0;
            if (!isShipped || !isComplete) {
                // leave out the given roots the store lacks, such as those of a former layer
                const loadable = await Promise.all(
                    has.map((each) => this.isLoadable(each, runtimes)),
                );
                const given = has.filter((_each, index) => loadable[index] === true);

                // list stored complete builds for full pulls, or layer builds for runtime pulls
                const shipped =
                    runtimes === "all" ? await this.#completeManifests() : this.layer.builds();

                // lease the known roots and their attached files until the root is recorded
                const known = isComplete ? [...given, root] : given;
                const attached = await Promise.all(
                    known.map((each) => this.attachments(each.digest)),
                );
                const files = attached.flat().map((file) => file.digest);
                await this.blobs.lease(
                    [...known.map((each) => each.digest), ...files],
                    this.#leasedUntil,
                );

                // read what it lacks, without the attached files that are here
                const isStored = await this.has(files);
                const entries = source.closure(root, {
                    runtimes,
                    has: [
                        ...known,
                        ...shipped.map((digest) => ({ kind: "manifest" as const, digest })),
                        ...files
                            .filter((_file, index) => isStored[index] === true)
                            .map((digest) => ({ kind: "file" as const, digest })),
                    ],
                });
                const counted = (async function* () {
                    for await (const entry of entries) {
                        read += 1;
                        yield entry;
                    }
                })();
                await this.#pack(this.#parsed(counted), "verify", origin, root);

                // refuse an image whose bundles the source has in part
                if (root.kind === "image" && !(await this.#hasBundles(root.digest))) {
                    throw BuildError.of(
                        "BLOB_NOT_FOUND",
                        `files of image '${root.digest}' not found: its source lacks files of an attached bundle`,
                    );
                }

                // record what each runtime loads of an image
                if (root.kind === "image" && runtimes !== "all" && !isComplete) {
                    const layer = this.layer.digest ?? null;
                    await this.database
                        .insert(buildOutput)
                        .values(runtimes.map((name) => ({ manifest: root.digest, name, layer })))
                        .onConflictDoUpdate({
                            target: [buildOutput.manifest, buildOutput.name],
                            set: { layer },
                        });
                }
            }

            // log the root with the objects read from the source, none for a root stored whole
            this.scope.log.info("destack.build.pulled", {
                [`destack.build.${root.kind}`]: root.digest,
                "destack.build.read.count": read,
            });
        });
    }

    /** Report whether this store already holds every object a root needs for the runtimes. */
    async #isPulled(
        root: Pick<BuildObject, "kind" | "digest">,
        runtimes: readonly Runtime[] | "all",
        isKnown: boolean,
    ): Promise<boolean> {
        // check recorded runtime outputs for an image pulled by runtime
        if (root.kind === "image" && runtimes !== "all") {
            const pulled = await Promise.all(
                runtimes.map((runtime) => this.#hasOutput(root.digest, runtime)),
            );
            if (pulled.every(Boolean)) {
                return true;
            }
        }
        if (!isKnown) {
            return false;
        }

        // find the builds not recorded whole
        const builds =
            root.kind === "image"
                ? BuildImage.builds(await this.image(root.digest))
                : [root.digest];
        const stored = builds.filter((build) => !this.#isShipped(build, runtimes));
        const complete = await this.#complete(stored, this.#isLayerMounted(buildManifest.layer));
        const partial = stored.filter((build) => !complete.has(build));
        if (partial.some((build) => this.layer.head(build) === undefined)) {
            return false;
        }

        // require every file of those the layer ships, which it does not record
        const roots = partial.map((digest) => ({ kind: "manifest" as const, digest }));
        const objects = await BuildObject.of(this, roots);
        const files = objects.filter(({ kind }) => kind === "file");
        const here = await this.has(files.map(({ digest }) => digest));

        return here.every(Boolean);
    }

    /** List complete manifests stored with all their files outside any layer. */
    async #completeManifests(): Promise<Digest[]> {
        const rows = await this.database
            .select({ digest: buildManifest.digest })
            .from(buildManifest)
            .where(and(eq(buildManifest.isComplete, true), isNull(buildManifest.layer)));

        return rows.map((row) => row.digest);
    }

    /** Store an image once every build it lists is recorded, returning its digest. */
    putImage(image: BuildImage): Promise<Digest> {
        return this.scope.span("destack.build.put_image", {}, async () => {
            // take an image the store already keeps complete, else write its canonical bytes under their digest
            const bytes = BuildImage.serialize(image);
            const digest = await Digest.of(bytes, this.environment.crypto);
            const [isKept] = await this.complete([{ kind: "image", digest }]);
            if (isKept === true) {
                return digest;
            }
            await this.write(
                (async function* () {
                    yield TarballEntry.of(BuildObject.path({ kind: "image", digest }), bytes);
                })(),
                BuildOrigin.machine,
            );

            return digest;
        });
    }

    /** List the files a build references from its index: the layer's table, else its rows. */
    async references(build: Digest): Promise<BuildObject[]> {
        // read a layered build's files from the layer's table
        const layered = this.layer.references(build);
        if (layered !== undefined) {
            return layered.map((file) => ({ kind: "file", ...file }));
        }

        // read a build stored whole in a source from that source
        const store = await this.storeOf({ kind: "manifest", digest: build });
        if (store === undefined) {
            throw BuildError.of("MANIFEST_NOT_FOUND", `package manifest '${build}' not found`);
        } else if (store !== this) {
            return await store.references(build);
        }

        // read the store's rows of the build, each with the size its blob has where it lies
        const rows = await this.database
            .select({ digest: buildReference.digest })
            .from(buildReference)
            .where(eq(buildReference.manifest, build));
        const located = await this.locate(rows.map((row) => row.digest));

        return rows.map((row) => ({
            kind: "file",
            digest: row.digest,
            size: present(located.get(row.digest), `the blob '${row.digest}' of '${build}'`).size,
        }));
    }

    /** List the manifests and images referencing a blob or build, in the layer and sources too. */
    async referrers(digest: Digest): Promise<Digest[]> {
        // read the recorded references, the layer's images and each source's
        const rows = await this.database
            .select({ manifest: buildReference.manifest })
            .from(buildReference)
            .where(eq(buildReference.digest, digest));
        const sourced = await Promise.all(this.sources.map((source) => source.referrers(digest)));

        return [
            ...new Set([
                ...rows.map((row) => row.manifest),
                ...this.layer.referrers(digest),
                ...sourced.flat(),
            ]),
        ];
    }

    /** Digest an image's content: its builds' content and links, the same across releases. */
    async identify(digest: Digest): Promise<Digest> {
        // map each build and each of its links to its content
        const image = await this.image(digest);
        const builds = await Promise.all(
            Object.entries(image.builds).map(async ([build, links]) => {
                const linked = await Promise.all(
                    Object.entries(links).map(
                        async ([name, target]) => [name, await this.content(target)] as const,
                    ),
                );

                return [
                    await this.content(Digest.parse(build)),
                    Object.fromEntries(linked),
                ] as const;
            }),
        );

        // digest the image over them
        const root = await this.content(image.root);

        return await Digest.json(
            { root, builds: Object.fromEntries(builds) },
            this.environment.crypto,
        );
    }

    /** Digest a build's content once, its manifest without a release's versions. */
    content(build: Digest): Promise<Digest> {
        // digest the build's manifest, forgetting a failed read
        const known = this.#contents.get(build);
        if (known !== undefined) {
            return known;
        }
        const reading = (async () =>
            await BuildManifest.content(await this.get(build), this.environment.crypto))();
        this.#contents.set(build, reading);
        reading.catch(() => this.#contents.delete(build));

        return reading;
    }

    /** Read the platform's bundle for a runtime, which the layer parses once. */
    platform(runtime: BuildBundleRuntime): Promise<BuildBundle> {
        return BuildBundle.platform(runtime, this.layer, this.environment.crypto);
    }

    /** Read an image's bundle for a runtime once, an app's bound to the platform's. */
    bundle(image: Digest, runtime: BuildBundleRuntime): Promise<BuildBundle> {
        return this.#bundle(`${image} ${runtime}`, async () => {
            // take the platform's bundle for a builtin or library
            const platform = await this.platform(runtime);
            const root = await this.get((await this.image(image)).root);
            if (!BuildBundle.isInstallable(root, runtime)) {
                return platform;
            }

            // bind the newest link of the app to the platform
            const fields = { runtime, linkage: "dynamic", images: [image] } as const;
            const bundle = (await BuildBundle.newest(fields, this)).bind(platform);

            // log the bundle and the platform
            this.scope.log.info("destack.build.bundled", {
                "destack.build.image": image,
                "destack.build.runtime": runtime,
                "destack.build.bundle": bundle.digest,
                "destack.build.platform": platform.digest,
            });

            return bundle;
        });
    }

    /** Read a bundle once. */
    #bundle(key: string, read: () => Promise<BuildBundle>): Promise<BuildBundle> {
        // reuse a read, forgetting a failed one
        const known = this.#bundles.get(key);
        if (known !== undefined) {
            return known;
        }
        const reading = read();
        this.#bundles.set(key, reading);
        reading.catch(() => this.#bundles.delete(key));

        return reading;
    }

    /** Link the builtins an image leaves to its host, from the layer the store ships. */
    async host(image: BuildImage): Promise<BuildImage> {
        // link the image to the shipped builds
        const builds = { "destack.build.count": BuildImage.builds(image).length };

        return await this.scope.span("destack.build.host.link", builds, () =>
            this.layer.host.link(image, (digest) => this.get(digest)),
        );
    }

    /** Read a stored image's blob once, since an image is immutable, recorded or not. */
    image(digest: Digest): Promise<BuildImage> {
        // take a layered image as the layer parses it for every store over it
        const layered = this.layer.image(digest);
        if (layered !== undefined) {
            return Promise.resolve(layered);
        }

        // read the image's bytes, forgetting a failed read
        const known = this.#images.get(digest);
        if (known !== undefined) {
            return known;
        }
        const reading = (async () => {
            // read an image a source has in place
            const location = (await this.locate([digest])).get(digest);
            if (location === undefined) {
                // place the image's builds in its source, which keeps it whole
                const source = present(await this.#sourceOf(digest), `image '${digest}'`);
                const read = await source.image(digest);
                for (const build of BuildImage.builds(read)) {
                    this.#located.set(build, source);
                }

                return read;
            }

            // read the image's bytes here
            return BuildImage.deserialize(await this.bytes(digest));
        })();
        this.#images.set(digest, reading);
        reading.catch(() => this.#images.delete(digest));

        return reading;
    }

    /** Open the root of an image that the store has in blobs, recorded or not. */
    async rootOf(image: Digest): Promise<BuildReader | undefined> {
        // find the image
        if (!(await this.locate([image])).has(image)) {
            return undefined;
        }

        // read the manifest of its root
        const { root } = await this.image(image);
        if (!(await this.locate([root])).has(root)) {
            return undefined;
        }
        const bytes = await this.bytes(root);
        const manifest = BuildManifest.deserialize(bytes);
        const head = BuildStore.#manifestFile(root, bytes.length);

        return this.#open({ bytes, manifest }, head, this.fileCache);
    }

    /** Read an image's builds by package name, its root's among them, each with its package. */
    async entriesOf(image: BuildImage): Promise<Record<string, DependencyRelease>> {
        return await BuildImage.entries(image, (digest) => this.get(digest));
    }

    /** Record an image whose blobs the store has, such as a moved space's, its builds first. */
    async record(digest: Digest): Promise<void> {
        // read the image from the blobs
        const stream = BuildStore.#readable(this.blobs.read(digest));
        const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
        const image = BuildImage.parse(
            JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)),
        );

        // record each build that no mounted layer has, then the image
        const imageBuilds = BuildImage.builds(image);
        const stored = await this.here(imageBuilds);
        const builds = imageBuilds
            .filter((build) => stored.has(build) || this.layer.head(build) === undefined)
            .map((build) => ({ kind: "manifest", digest: build }) as const);
        await this.#recordObjects([...builds, { kind: "image", digest }], new Map());

        // write the image's layer to its output rows
        const [row] = await this.database
            .select({ layer: buildManifest.layer })
            .from(buildManifest)
            .where(eq(buildManifest.digest, digest));
        if (row !== undefined) {
            await this.database
                .update(buildOutput)
                .set({ layer: row.layer })
                .where(eq(buildOutput.manifest, digest));
        }
    }

    /** Attach stored blobs to a build or image. */
    async attach(subject: Digest, files: readonly PackageFile[]): Promise<void> {
        if (files.length === 0) {
            return;
        }
        await this.head(subject);
        await this.#attachAll(new Map([[subject, files]]));
    }

    /** Attach stored blobs to one or more builds or images in one transaction. */
    async #attachAll(attached: ReadonlyMap<Digest, readonly PackageFile[]>): Promise<void> {
        // require the blobs, and store any only in the layer
        const entries = [...attached].filter(([, files]) => files.length > 0);
        if (entries.length === 0) {
            return;
        }
        await Promise.all(entries.map(([subject, files]) => this.#requireStored(subject, files)));
        const allFiles = entries.flatMap(([, files]) => files);
        await this.#copyUp(allFiles.map(({ digest }) => ({ kind: "file", digest })));

        // record every subject's attachments in one transaction, keeping those another writer recorded the same
        await this.database.transaction(async (transaction) => {
            await transaction
                .insert(buildAttachment)
                .values(
                    entries.flatMap(([subject, files]) =>
                        files.map((file) => ({
                            subject,
                            path: file.path,
                            digest: file.digest,
                            size: file.size,
                            mediaType: file.mediaType,
                        })),
                    ),
                )
                .onConflictDoNothing();
        });

        // refuse a path another writer attached a different file at
        await Promise.all(
            entries.map(async ([subject, files]) => {
                const recorded = new Map(
                    (await this.attachments(subject)).map((file) => [file.path, file.digest]),
                );
                const conflict = files.find((file) => recorded.get(file.path) !== file.digest);
                if (conflict !== undefined) {
                    throw BuildError.of(
                        "ATTACHMENT_CONFLICT",
                        `cannot attach attachment '${conflict.path}' to build '${subject}': another file is attached there`,
                    );
                }
            }),
        );
    }

    /** Store a build's graph: each module's file, all attached together at its module's path. */
    async attachGraph(subject: Digest, modules: readonly graph.Module[]): Promise<void> {
        // encode each module's file, then attach them at once
        const { crypto } = this.environment;
        const encoded = await Promise.all(
            modules.map(async (module) => ({
                path: `${GRAPH_PREFIX}${module.path}`,
                bytes: (await graph.Module.file(module, crypto)).bytes,
                mediaType: "application/json",
            })),
        );
        await this.attachBytes(subject, encoded);
    }

    /** Store files' bytes in one put and attach them to a build together. */
    async attachBytes(
        subject: Digest,
        attached: readonly {
            readonly path: string;
            readonly bytes: Uint8Array<ArrayBuffer>;
            readonly mediaType: string;
        }[],
    ): Promise<void> {
        // digest and store the bytes in one put
        const { crypto } = this.environment;
        const digested = await Promise.all(
            attached.map(async (file) => ({
                ...file,
                digest: await Digest.of(file.bytes, crypto),
            })),
        );
        await this.blobs.put(
            digested.map(({ digest, bytes }) => ({
                digest,
                size: bytes.byteLength,
                open: async () => BuildStore.#chunks(bytes),
            })),
            this.#lease,
        );

        // attach them at once
        const files = digested.map(({ path, digest, bytes, mediaType }) => ({
            path,
            digest,
            size: bytes.byteLength,
            mediaType,
        }));
        await this.attach(subject, files);
    }

    /** Attach a source build's graph files to a build as they are, a graph naming no versions. */
    async copyGraph(source: Digest, subject: Digest): Promise<void> {
        // store the files in one put, copying those only the source's store holds
        const files = await this.#graphFiles(source);
        await this.blobs.put(
            files.map((file) => ({
                digest: file.digest,
                size: file.size,
                open: async () => BuildStore.#chunks(await this.file(file)),
            })),
            this.#lease,
        );

        // attach them at once
        await this.attach(subject, files);
    }

    /** Report whether a build carries its graph here or in a source, without pulling it. */
    async isIndexed(subject: Digest): Promise<boolean> {
        return (await this.#attachedGraph(subject)).length > 0;
    }

    /** List a build's graph files, pulling the build with its attachments when it has none here. */
    async #graphFiles(subject: Digest): Promise<PackageFile[]> {
        // take the attached graph, else pull the package's build whole, which brings its attachments
        let attached = await this.#attachedGraph(subject);
        const owner = (await this.get(subject)).package;
        if (attached.length === 0 && this.#pullRemote !== undefined && "id" in owner) {
            await this.#pullRemote(owner.id, subject);
            attached = await this.#attachedGraph(subject);
        }

        // refuse a build no builder attached a graph to
        if (attached.length === 0) {
            throw BuildError.of("GRAPH_NOT_FOUND", `graph of build '${subject}' not found`);
        }

        return attached;
    }

    /** List the graph files attached to a build here or in a source. */
    async #attachedGraph(subject: Digest): Promise<PackageFile[]> {
        const attached = await this.attachments(subject);

        return attached.filter((file) => file.path.startsWith(GRAPH_PREFIX));
    }

    /** Report whether an attachment path belongs to a build's source maps. */
    static isMapPath(path: string): boolean {
        return path.startsWith(MAP_PREFIX);
    }

    /** Store a build's source maps, each attached at its generated file's path. */
    async attachMaps(
        subject: Digest,
        maps: ReadonlyMap<string, Uint8Array<ArrayBuffer>>,
    ): Promise<void> {
        if (maps.size === 0) {
            return;
        }
        const encoded = [...maps].map(([generated, bytes]) => ({
            path: `${MAP_PREFIX}${generated}`,
            bytes,
            mediaType: "application/json",
        }));
        await this.attachBytes(subject, encoded);
    }

    /** Attach a source build's source maps to a build when it has any. */
    async copyMaps(source: Digest, subject: Digest): Promise<void> {
        // leave builds without source maps as they are
        const files = await this.#attachedMaps(source);
        if (files.length === 0) {
            return;
        }
        await this.blobs.put(
            files.map((file) => ({
                digest: file.digest,
                size: file.size,
                open: async () => BuildStore.#chunks(await this.file(file)),
            })),
            this.#lease,
        );
        await this.attach(subject, files);
    }

    /** Report whether a build carries source maps here or in a source, without pulling them. */
    async hasMaps(subject: Digest): Promise<boolean> {
        return (await this.#attachedMaps(subject)).length > 0;
    }

    /** Read lazy loaders for a build's attached source maps, keyed by generated path. */
    async maps(subject: Digest): Promise<Map<string, () => Promise<Uint8Array<ArrayBuffer>>>> {
        const attached = await this.#attachedMaps(subject);

        return new Map(
            attached.map((file) => [file.path.slice(MAP_PREFIX.length), () => this.file(file)]),
        );
    }

    /** List the source map files attached to a build here or in a source. */
    async #attachedMaps(subject: Digest): Promise<PackageFile[]> {
        const attached = await this.attachments(subject);

        return attached.filter((file) => file.path.startsWith(MAP_PREFIX));
    }

    /** Read a build's graph: each module's file attached to it. */
    async graph(subject: Digest): Promise<graph.Module[]> {
        return await Promise.all(
            (await this.#graphFiles(subject)).map(async (file) =>
                graph.Module.parse(JSON.parse(new TextDecoder().decode(await this.file(file)))),
            ),
        );
    }

    /** List a subject's attachments, as OCI's referrers API does. */
    async attachments(subject: Digest): Promise<PackageFile[]> {
        // read the attachments attached here
        const rows = await this.database
            .select({
                path: buildAttachment.path,
                digest: buildAttachment.digest,
                size: buildAttachment.size,
                mediaType: buildAttachment.mediaType,
            })
            .from(buildAttachment)
            .where(eq(buildAttachment.subject, subject));

        // read the layer's, else a source's
        const shipped = this.layer.attachments(subject);
        if (rows.length === 0 && shipped.length > 0) {
            return [...shipped];
        } else if (rows.length === 0 && !(await this.contains(subject))) {
            const source = await this.#sourceOf(subject);

            return (await source?.attachments(subject)) ?? rows;
        }

        return rows.toSorted((left, right) => comparePath(left, right));
    }

    /** Read a subject's attachment at a path, absent for none. */
    async attachment(subject: Digest, path: string): Promise<PackageFile | undefined> {
        // read the subject's own attachment
        const [row] = await this.database
            .select({
                path: buildAttachment.path,
                digest: buildAttachment.digest,
                size: buildAttachment.size,
                mediaType: buildAttachment.mediaType,
            })
            .from(buildAttachment)
            .where(and(eq(buildAttachment.subject, subject), eq(buildAttachment.path, path)));

        // read the layer's, else a source's
        const shipped = this.layer.attachments(subject).find((file) => file.path === path);
        if (row === undefined && shipped !== undefined) {
            return shipped;
        } else if (row === undefined && !(await this.contains(subject))) {
            const source = await this.#sourceOf(subject);

            return await source?.attachment(subject, path);
        }

        return row;
    }

    /** Read what each build of a stored image requires once, as images never change. */
    requirements(image: Digest): Promise<readonly BuildRequirements[]> {
        // read each image's manifests once, forgetting a failed read
        const known = this.#requirements.get(image);
        if (known !== undefined) {
            return known;
        }
        const reading = (async () => {
            // answer an image a source keeps from the source, which reads it once for every store reading through
            const isHere = (await this.locate([image])).has(image);
            const source = isHere ? undefined : await this.#sourceOf(image);
            if (source !== undefined) {
                return await source.requirements(image);
            }

            // read the manifest of each build the image holds, at once
            const builds = BuildImage.builds(await this.image(image));

            return await Promise.all(
                builds.map(async (build) => {
                    const { package: built, requires } = await this.get(build);

                    return { package: built, requires };
                }),
            );
        })();
        this.#requirements.set(image, reading);
        reading.catch(() => this.#requirements.delete(image));

        return reading;
    }

    /** Count the bytes the store takes: its blobs. */
    async size(): Promise<number> {
        return await this.blobs.size();
    }

    /** Delete what nothing retains. */
    async prune(): Promise<void> {
        await this.blobs.collect(0);
    }

    /** Store a build's content under a release, a new manifest over the same lists and files. */
    async release(
        digest: Digest,
        versions: { readonly version: Version; readonly destack: Version },
    ): Promise<Digest> {
        // leave an npm unit's build, and one already at the versions, as it is
        const source = await this.contents(digest);
        const { manifest } = source;
        if (
            !BuildManifest.isPackage(manifest) ||
            (manifest.package.version === versions.version && manifest.destack === versions.destack)
        ) {
            return digest;
        }

        // store the manifest of the release over the same content
        const released = source.rewrite(
            () => ({
                ...manifest,
                package: { ...manifest.package, version: versions.version },
                destack: versions.destack,
            }),
            new BuildFileCache(),
        );
        const stored = await this.put(released);

        // give it the source's graph, unless it has one
        if (!(await this.isIndexed(stored)) && (await this.isIndexed(digest))) {
            await this.copyGraph(digest, stored);
        }

        return stored;
    }

    /** Read a build's manifest, verified and parsed once. */
    async get(digest: Digest): Promise<BuildManifest> {
        // return a layered manifest directly without reading its bytes from disk
        const layered = this.layer.manifest(digest);
        if (layered !== undefined) {
            return await layered;
        }

        return (await this.contents(digest)).manifest;
    }

    /** Open the root build of a stored image. */
    async root(image: Digest): Promise<BuildReader> {
        return await this.contents((await this.image(image)).root);
    }

    /** Open a stored build, absent for a build the store does not record. */
    find(digest: Digest): Promise<BuildReader | undefined> {
        return this.#find(digest);
    }

    /** Open a stored build for selective reads, with a reader its caller keeps while it reads. */
    async contents(digest: Digest): Promise<BuildReader> {
        const contents = await this.#find(digest);
        if (contents === undefined) {
            throw BuildError.of("MANIFEST_NOT_FOUND", `package manifest '${digest}' not found`);
        }

        return contents;
    }

    /** Open stored builds at once, reading records, manifests and requested lists in batches. */
    async readers(
        digests: readonly Digest[],
        lists: readonly BuildListKind[] = [],
    ): Promise<Map<Digest, BuildReader>> {
        // find the manifest heads of the builds recorded here, skipping layered and located builds
        const unique = [...new Set(digests)];
        const here = unique.filter(
            (digest) => this.layer.head(digest) === undefined && !this.#located.has(digest),
        );
        const heads = new Map<Digest, PackageFile>();
        for (let start = 0; start < here.length; start += BATCH_ROWS) {
            const rows = await this.database
                .select({ digest: buildManifest.digest, size: buildManifest.size })
                .from(buildManifest)
                .where(inArray(buildManifest.digest, here.slice(start, start + BATCH_ROWS)));
            for (const row of rows) {
                heads.set(row.digest, BuildStore.#manifestFile(row.digest, row.size));
            }
        }

        // reuse the manifests read before, and read the others in one batch
        const manifests = new Map<Digest, Promise<StoredManifest>>();
        for (const digest of heads.keys()) {
            const known = this.#manifests.get(digest);
            if (known !== undefined) {
                manifests.set(digest, known);
            }
        }
        const unread = [...heads.values()].filter((head) => !manifests.has(head.digest));
        const manifestBytes = await this.batch(unread);
        for (const file of unread) {
            const bytes = found(manifestBytes, file.digest);
            await PackageFile.verify(file, bytes, this.environment.crypto);
            const stored = Promise.resolve({
                bytes,
                manifest: BuildManifest.deserialize(bytes),
            });
            manifests.set(file.digest, stored);
            this.#manifests.set(file.digest, stored);
        }

        // read uncached requested lists in one batch
        const read = new Map(
            await Promise.all(
                [...manifests].map(async ([digest, manifest]) => [digest, await manifest] as const),
            ),
        );
        const listFiles = new Map<Digest, PackageFile>();
        for (const stored of read.values()) {
            for (const file of BuildManifest.listFiles(stored.manifest, lists)) {
                if (!BuildReader.isListCached(this.fileCache, file)) {
                    listFiles.set(file.digest, file);
                }
            }
        }
        const listBytes = await this.batch([...listFiles.values()]);

        // open local and layered builds first, scoping each reader's preloaded lists to its own
        const opened = new Map<Digest, BuildReader>();
        const remaining: Digest[] = [];
        for (const digest of unique) {
            const head = heads.get(digest);
            if (head !== undefined) {
                const stored = found(read, digest);
                const ownLists = new Map<Digest, Uint8Array<ArrayBuffer>>();
                for (const file of BuildManifest.listFiles(stored.manifest, lists)) {
                    const bytes = listBytes.get(file.digest);
                    if (bytes !== undefined) {
                        ownLists.set(file.digest, bytes);
                    }
                }
                opened.set(digest, this.#open(stored, head, this.fileCache, ownLists));
            } else if (this.layer.head(digest) !== undefined) {
                opened.set(digest, await this.contents(digest));
            } else {
                remaining.push(digest);
            }
        }

        // batch remaining builds through their located keepers and sources
        if (remaining.length > 0) {
            for (const [keeper, foundHeads] of await this.#locateInSources(remaining)) {
                for (const [digest, reader] of await keeper.readers(
                    [...foundHeads.keys()],
                    lists,
                )) {
                    opened.set(digest, reader);
                }
            }
            const missing = remaining.find((digest) => !opened.has(digest));
            if (missing !== undefined) {
                throw BuildError.of(
                    "MANIFEST_NOT_FOUND",
                    `package manifest '${missing}' not found`,
                );
            }
        }

        // preserve the requested digest order
        return new Map(unique.map((digest) => [digest, found(opened, digest)] as const));
    }

    /** Open a stored build for selective reads, absent for a build the store does not record. */
    async #find(digest: Digest): Promise<BuildReader | undefined> {
        // open a layered build over the manifest and lists the layer parses for every store over it
        const layered = this.layer.manifest(digest);
        const layeredBytes = this.layer.read(digest);
        const layeredHead = this.layer.head(digest);
        if (layered !== undefined && layeredBytes !== undefined && layeredHead !== undefined) {
            const stored = { bytes: await layeredBytes, manifest: await layered };

            return this.#open(stored, layeredHead, this.layer.fileCache);
        }

        // find where the build's manifest lies, forgetting the manifest of a build no longer recorded
        const placed = await this.#place(digest);
        if (placed === undefined) {
            this.#manifests.delete(digest);

            return undefined;
        }

        // read its manifest once, sharing its source's, and forget a failed read
        const stored = this.#manifests.take(digest, () => {
            const reading =
                placed.source === undefined
                    ? this.file(placed.head).then((bytes) => ({
                          bytes,
                          manifest: BuildManifest.deserialize(bytes),
                      }))
                    : placed.source
                          .contents(digest)
                          .then((reader) => ({ bytes: reader.bytes, manifest: reader.manifest }));
            reading.catch(() => this.#manifests.delete(digest));

            return reading;
        });

        return this.#open(await stored, placed.head, this.fileCache);
    }

    /** Find where a build's manifest lies: its image's source, else here, else a source. */
    async #place(
        digest: Digest,
    ): Promise<
        { readonly head: PackageFile; readonly source: BuildStore | undefined } | undefined
    > {
        // look in the source keeping the build's image whole, then here, then in the first source with it
        const keeper = this.#located.get(digest);
        const kept = keeper === undefined ? undefined : await keeper.#head(digest);
        const local = kept === undefined ? await this.#head(digest) : undefined;
        const source =
            kept === undefined && local === undefined ? await this.#sourceOf(digest) : undefined;
        const head =
            kept ?? local ?? (source === undefined ? undefined : await source.#head(digest));

        return head === undefined
            ? undefined
            : { head, source: kept === undefined ? source : keeper };
    }

    /** Open a build's reader over its manifest's listed files, parsing its lists into a cache. */
    #open(
        { bytes, manifest }: StoredManifest,
        head: PackageFile,
        fileCache: BuildFileCache,
        listBytes: ReadonlyMap<Digest, Uint8Array<ArrayBuffer>> = new Map(),
    ): BuildReader {
        // locate all the build's files in one query, on the first read of a file past its lists
        const lists = new Set(BuildManifest.listFiles(manifest).map((list) => list.digest));
        let located: Promise<ReadonlyMap<Digest, BlobLocation>> | undefined;
        const locate = async () => {
            located ??= reader
                .files()
                .then((files) => this.locate(files.map((file) => file.digest)));

            return await located;
        };

        // open the build, streaming each file from where it lies
        const reader: BuildReader = new BuildReader(
            bytes,
            async (path, signal) => {
                // serve a buffered list directly from memory
                signal?.throwIfAborted();
                const file = await reader.file(path);
                const buffered = listBytes.get(file.digest);
                if (buffered !== undefined) {
                    return BuildStore.#readable(BuildStore.#chunks(buffered));
                }

                // stream a file stored here from its location
                const location = lists.has(file.digest)
                    ? undefined
                    : (await locate()).get(file.digest);
                if (location !== undefined) {
                    const read = BuildStore.#readable(this.#bytes(file.digest, location));

                    return signal ? Pipe.through(read, new TransformStream(), signal) : read;
                }

                // pull a file no store has, then stream it from the source holding it
                const owner = manifest.package;
                const isPullable = this.#pullRemote !== undefined && "id" in owner;
                let isReadable = await this.#isReadable(file.digest);
                if (isPullable && !isReadable) {
                    await this.#pullRemote(owner.id, head.digest);
                    isReadable = await this.#isReadable(file.digest);
                }

                // refuse a file no store has, by its build
                if (!isReadable) {
                    throw BuildError.of(
                        "BLOB_NOT_FOUND",
                        `file '${path}' of build '${head.digest}' of '${owner.name}' not found: blob '${file.digest}' is missing`,
                    );
                }
                const stream = this.#stream(file);

                return signal ? Pipe.through(stream, new TransformStream(), signal) : stream;
            },
            this.environment.crypto,
            fileCache,
            manifest,
        );

        return reader;
    }

    /** Lease a build or file until a moment, retaining it and what it references until then. */
    async lease(digest: Digest, expiresAt: Date): Promise<void> {
        await this.blobs.lease([digest], expiresAt.getTime());
    }

    /** Retain builds and images under a root's name, such as a space's, until it retains others. */
    async retain(name: string, roots: ReadonlySet<Digest>): Promise<void> {
        await this.database.transaction((transaction) =>
            BuildStore.replaceRoot(transaction, name, roots),
        );
    }

    /** Forget a root, leaving what only it retained to a collection. */
    async forget(name: string): Promise<void> {
        await this.retain(name, new Set());
    }

    /** Copy in what builds and images have only through the layer, as overlayfs does. */
    copyUp(roots: readonly Pick<BuildObject, "kind" | "digest">[]): Promise<void> {
        return this.scope.span("destack.build.copy_up", {}, () => this.#copyUp(roots));
    }

    /** Copy up retained images' builds and files held only in the lower layer, then re-record. */
    async copyUpLower(): Promise<void> {
        // skip without a lower layer
        if (this.layer.lower === undefined) {
            return;
        }

        // collect retained image roots from spaces
        const retained = [
            ...new Set([...(await this.roots()).values()].flatMap((digests) => [...digests])),
        ].map((digest) => Digest.parse(digest));
        if (retained.length === 0) {
            return;
        }

        // find lower-only images, builds and stored builds' lower-only files
        const roots: Pick<BuildObject, "kind" | "digest">[] = [];
        const storedImages: Digest[] = [];
        const storedBuilds: Digest[] = [];
        const upperDigest = this.layer.digest;
        const isLowerOnly = (digest: Digest): boolean => {
            const owner = this.layer.layerOf(digest);

            return owner !== undefined && owner !== upperDigest;
        };
        for (const digest of retained) {
            if ((await this.#head(digest)) === undefined) {
                continue;
            }
            if (isLowerOnly(digest)) {
                roots.push({ kind: "image", digest });
            } else if (this.layer.layerOf(digest) === undefined) {
                storedImages.push(digest);
            }
            const image = await this.image(digest);
            for (const build of BuildImage.builds(image)) {
                if (isLowerOnly(build)) {
                    roots.push({ kind: "manifest", digest: build });
                } else if (this.layer.layerOf(build) === undefined) {
                    storedBuilds.push(build);
                }
            }
        }
        for (let start = 0; start < storedBuilds.length; start += BATCH_ROWS) {
            const references = await this.database
                .select({ digest: buildReference.digest })
                .from(buildReference)
                .where(
                    inArray(buildReference.manifest, storedBuilds.slice(start, start + BATCH_ROWS)),
                );
            for (const { digest } of references) {
                if (isLowerOnly(digest)) {
                    roots.push({ kind: "file", digest });
                }
            }
        }

        // copy up the lower-only roots, then re-record stored images so rows drop the lower layer
        if (roots.length > 0) {
            await this.copyUp(roots);
        }
        for (const digest of storedImages) {
            await this.record(digest);
        }
    }

    /** Store the layered objects of the roots the store lacks, trusted as the host's own. */
    async #copyUp(roots: readonly Pick<BuildObject, "kind" | "digest">[]): Promise<void> {
        // copy nothing without a layer
        if (this.layer.isEmpty || roots.length === 0) {
            return;
        }

        // list each build's objects, each image's own record and each file, of the roots the store has
        const unique = [...new Map(roots.map((root) => [root.digest, root])).values()];
        const heads = await Promise.all(
            unique
                .filter((root) => root.kind !== "file")
                .map(async (root) => ({ ...root, head: await this.#head(root.digest) })),
        );
        const blobs = unique.flatMap((root): BuildObject[] => {
            const size = root.kind === "file" ? this.layer.size(root.digest) : undefined;

            return size === undefined ? [] : [{ kind: "file", digest: root.digest, size }];
        });
        const listed = heads.filter((root) => root.kind === "manifest" && root.head !== undefined);
        const complete = await this.#complete(
            listed.map((root) => root.digest),
            isNull(buildManifest.layer),
        );
        const builds = listed.filter((root) => !complete.has(root.digest));
        const images = heads.flatMap((root): BuildObject[] =>
            root.kind === "image" && root.head !== undefined
                ? [{ kind: "image", digest: root.digest, size: root.head.size }]
                : [],
        );
        const objects = [...(await BuildObject.of(this, builds)), ...images, ...blobs];

        // find the layered objects the store lacks: files without a pack, records not complete
        const layered = objects.filter((object) =>
            object.kind === "file"
                ? this.layer.size(object.digest) !== undefined
                : this.layer.head(object.digest) !== undefined,
        );
        const files = layered
            .filter((object) => object.kind === "file")
            .map((object) => object.digest);
        const packed = new Set((await this.blobs.placements(files)).map(({ digest }) => digest));
        const records = layered
            .filter((object) => object.kind !== "file")
            .map((object) => object.digest);
        const rows = await this.#complete(records, isNull(buildManifest.layer));
        const copied = layered.filter((object) =>
            object.kind === "file" ? !packed.has(object.digest) : !rows.has(object.digest),
        );

        // store the files from the layer, prefetching up to PACK_BYTES
        const copiedFiles = copied.filter((object) => object.kind === "file");
        const prefetched = new Map<
            number,
            { readonly size: number; readonly read: Promise<Uint8Array<ArrayBuffer>> }
        >();
        let prefetchedBytes = 0;
        let nextPrefetch = 0;
        const fillPrefetch = (): void => {
            while (nextPrefetch < copiedFiles.length) {
                const item = copiedFiles[nextPrefetch];
                if (item === undefined) {
                    break;
                }
                const size = present(
                    this.layer.size(item.digest),
                    `the layered blob ${item.digest}`,
                );
                if (prefetched.size > 0 && prefetchedBytes + size > PACK_BYTES) {
                    break;
                }
                prefetched.set(nextPrefetch, {
                    size,
                    read: present(this.layer.read(item.digest), `the layered blob ${item.digest}`),
                });
                prefetchedBytes += size;
                nextPrefetch += 1;
            }
        };
        await this.blobs.put(
            copiedFiles.map(({ digest }, index) => ({
                digest,
                size: present(this.layer.size(digest), `the layered blob ${digest}`),
                open: async () => {
                    // keep the prefetch window full up to PACK_BYTES ahead of the pack writer
                    fillPrefetch();
                    const entry = found(prefetched, index);
                    const bytes = await entry.read;
                    prefetched.delete(index);
                    prefetchedBytes -= entry.size;

                    return BuildStore.#chunks(bytes);
                },
            })),
            this.#lease,
        );

        // record the manifests and images from the layer, trusted as the host's own
        const recorded = copied.filter((object) => object.kind !== "file");
        await this.#pack(this.#readLayered(recorded), "trust", BuildOrigin.machine);
    }

    /** Find which of some manifests and images the store records complete, by an accepted row. */
    async #complete(
        digests: readonly Digest[],
        accepted: SQLWrapper,
    ): Promise<ReadonlySet<Digest>> {
        const rows = new Set<Digest>();
        for (let start = 0; start < digests.length; start += BATCH_ROWS) {
            const stored = await this.database
                .select({ digest: buildManifest.digest })
                .from(buildManifest)
                .where(
                    and(
                        inArray(buildManifest.digest, digests.slice(start, start + BATCH_ROWS)),
                        eq(buildManifest.isComplete, true),
                        accepted,
                    ),
                );
            for (const row of stored) {
                rows.add(row.digest);
            }
        }

        return rows;
    }

    /** Read the builds each root retains, by root name, the cache entries' roots left out. */
    async roots(): Promise<ReadonlyMap<string, ReadonlySet<string>>> {
        // group the root rows by name, the cache entries' roots left out
        const rows = await this.database.select().from(buildRoot);
        const roots = new Map<string, Set<string>>();
        for (const row of rows.filter((each) => !each.name.startsWith(CACHE_ROOT_PREFIX))) {
            const retained = roots.get(row.name) ?? new Set<string>();
            retained.add(row.digest);
            roots.set(row.name, retained);
        }

        return roots;
    }

    /** Delete every build's index, as the partition leaves its host. */
    async clear(): Promise<void> {
        await this.database.transaction(async (transaction) => {
            for (const table of [
                buildReference,
                buildAttachment,
                buildRoot,
                buildCache,
                buildManifest,
            ]) {
                await transaction.delete(table);
            }
        });
        this.#manifests.clear();
    }

    /** List the real directories the store's layer keeps files in, which its readers read. */
    layerDirectories(): Promise<readonly string[]> {
        return this.layer.directories();
    }

    /** Read a pooled file, which only a store pooling builds on a disk locates. */
    protected readPooled(path: string): Promise<Uint8Array<ArrayBuffer>> {
        throw BuildError.of(
            "BLOB_NOT_FOUND",
            `pooled file '${path}' not found: the store pools no builds`,
        );
    }

    /** Read a blob's bytes from where it lies, refusing a missing one through the packs. */
    async bytes(digest: Digest): Promise<Uint8Array<ArrayBuffer>> {
        // refuse a blob found nowhere through the packs
        const location = (await this.locate([digest])).get(digest);
        if (location === undefined) {
            return await this.blobs.bytes(digest);
        }

        // read it whole from where it lies
        const body = BuildStore.#readable(this.#bytes(digest, location));

        return new Uint8Array(await new Response(body).arrayBuffer());
    }

    /** Read one complete file and verify its exact bytes. */
    async file(file: PackageFile): Promise<Uint8Array<ArrayBuffer>> {
        // read and verify the file bytes, here or through a source
        const bytes = new Uint8Array(await new Response(this.#stream(file)).arrayBuffer());
        await PackageFile.verify(file, bytes, this.environment.crypto);

        return bytes;
    }

    /** Read many stored files whole from where each lies, keyed by digest. */
    async batch(files: readonly PackageFile[]): Promise<Map<Digest, Uint8Array<ArrayBuffer>>> {
        // skip empty batches without touching storage
        const result = new Map<Digest, Uint8Array<ArrayBuffer>>();
        if (files.length === 0) {
            return result;
        }

        // locate every file in one pass, then read packed blobs in one batch
        const located = await this.locate(files.map((file) => file.digest));
        const packed = [
            ...new Set(
                files
                    .filter((file) => located.get(file.digest)?.kind === "packed")
                    .map((file) => file.digest),
            ),
        ];
        if (packed.length > 0) {
            for await (const { digest, body } of this.blobs.batch(packed)) {
                const readable = BuildStore.#readable(body);
                result.set(digest, new Uint8Array(await new Response(readable).arrayBuffer()));
            }
        }

        // read each remaining file from its layer, pool, or source
        for (const file of files) {
            if (result.has(file.digest)) {
                continue;
            }
            const location = located.get(file.digest);
            const body = BuildStore.#readable(
                location === undefined
                    ? this.#slice(file, 0, Number.POSITIVE_INFINITY)
                    : this.#bytes(file.digest, location),
            );
            result.set(file.digest, new Uint8Array(await new Response(body).arrayBuffer()));
        }

        return result;
    }

    /** Describe the manifests or images recorded here or in sources, omitting missing digests. */
    async findHeads(digests: readonly Digest[]): Promise<Map<Digest, PackageFile>> {
        // take layered heads in memory, then query stored rows in batches
        const unique = [...new Set(digests)];
        const result = new Map<Digest, PackageFile>();
        const unlayered: Digest[] = [];
        for (const digest of unique) {
            const layered = this.layer.head(digest);
            if (layered !== undefined) {
                result.set(digest, BuildStore.#manifestFile(digest, layered.size));
            } else {
                unlayered.push(digest);
            }
        }
        for (let start = 0; start < unlayered.length; start += BATCH_ROWS) {
            const rows = await this.database
                .select({ digest: buildManifest.digest, size: buildManifest.size })
                .from(buildManifest)
                .where(inArray(buildManifest.digest, unlayered.slice(start, start + BATCH_ROWS)));
            for (const row of rows) {
                result.set(row.digest, BuildStore.#manifestFile(row.digest, row.size));
            }
        }

        // locate remaining digests across keepers and sources, accepting only those whose bytes are stored
        const missing = unique.filter((digest) => !result.has(digest));
        if (missing.length > 0) {
            for (const foundHeads of (await this.#locateInSources(missing)).values()) {
                for (const [digest, file] of foundHeads) {
                    result.set(digest, file);
                }
            }
        }

        return result;
    }

    /** Locate digests in previously located keepers and sources, grouped by owning store. */
    async #locateInSources(
        digests: readonly Digest[],
    ): Promise<Map<BuildStore, Map<Digest, PackageFile>>> {
        // group digests by their previously located keeper first
        const located = new Map<BuildStore, Map<Digest, PackageFile>>();
        const byKeeper = new Map<BuildStore, Digest[]>();
        let missing: Digest[] = [];
        for (const digest of digests) {
            const keeper = this.#located.get(digest);
            if (keeper !== undefined) {
                const group = byKeeper.get(keeper) ?? [];
                group.push(digest);
                byKeeper.set(keeper, group);
            } else {
                missing.push(digest);
            }
        }

        // confirm located keepers still hold their builds, falling back to sources for misses
        const record = (store: BuildStore, foundHeads: ReadonlyMap<Digest, PackageFile>) => {
            if (foundHeads.size === 0) {
                return;
            }
            const existing = located.get(store) ?? new Map<Digest, PackageFile>();
            for (const [digest, file] of foundHeads) {
                existing.set(digest, file);
                this.#located.set(digest, store);
            }
            located.set(store, existing);
        };
        for (const [keeper, group] of byKeeper) {
            const foundHeads = await BuildStore.#storedHeads(keeper, group);
            record(keeper, foundHeads);
            for (const digest of group) {
                if (!foundHeads.has(digest)) {
                    missing.push(digest);
                }
            }
        }

        // query remaining digests across each source in order
        for (const source of this.sources) {
            if (missing.length === 0) {
                break;
            }
            const foundHeads = await BuildStore.#storedHeads(source, missing);
            record(source, foundHeads);
            missing = missing.filter((digest) => !foundHeads.has(digest));
        }

        return located;
    }

    /** Describe the digests a store both records and has bytes for, in one batch. */
    static async #storedHeads(
        source: BuildStore,
        digests: readonly Digest[],
    ): Promise<Map<Digest, PackageFile>> {
        // query recorded heads and blob presence in parallel
        const [foundHeads, stored] = await Promise.all([
            source.findHeads(digests),
            source.has(digests),
        ]);
        const result = new Map<Digest, PackageFile>();
        for (let index = 0; index < digests.length; index += 1) {
            const digest = digests[index];
            const file = digest === undefined ? undefined : foundHeads.get(digest);
            if (digest !== undefined && stored[index] === true && file !== undefined) {
                result.set(digest, file);
            }
        }

        return result;
    }

    /** Describe many manifests or images here or in sources in batches, leaving bytes unread. */
    async heads(digests: readonly Digest[]): Promise<Map<Digest, PackageFile>> {
        // require every requested digest to exist here or in a source
        const result = await this.findHeads(digests);
        const missing = digests.find((digest) => !result.has(digest));
        if (missing !== undefined) {
            throw BuildError.of("MANIFEST_NOT_FOUND", `package manifest '${missing}' not found`);
        }

        return result;
    }

    /** Describe a manifest's or image's file here or in a source, leaving its bytes unread. */
    async head(digest: Digest): Promise<PackageFile> {
        // find the head here, else in the source storing it
        const local = await this.#head(digest);
        const source = local === undefined ? await this.#sourceOf(digest) : undefined;
        const head = local ?? (source === undefined ? undefined : await source.#head(digest));
        if (head === undefined) {
            throw BuildError.of("MANIFEST_NOT_FOUND", `package manifest '${digest}' not found`);
        }

        return head;
    }

    /** Describe a manifest's or image's file, absent for one the store does not record. */
    async #head(digest: Digest): Promise<PackageFile | undefined> {
        const record = await this.#recorded(digest);

        return record === undefined ? undefined : BuildStore.#manifestFile(digest, record.size);
    }

    /** Describe a manifest's or image's file by its digest and size. */
    static #manifestFile(digest: Digest, size: number): PackageFile {
        return { path: MANIFEST_PATH, digest, size, mediaType: "application/json" };
    }

    /** Pick the lower layer's digest first, else the first mounted layer, else null. */
    #primaryLayer(layers: readonly (string | null | undefined)[]): Digest | null {
        const mounted = layers.filter(
            (layer): layer is string => layer !== undefined && layer !== null,
        );
        const chosen = mounted.find((layer) => layer !== this.layer.digest) ?? mounted[0];

        return chosen === undefined ? null : Digest.parse(chosen);
    }

    /** Report whether a row relies on no layer, or on a layer the store mounts. */
    #isMounted(layer: string | null): boolean {
        return layer === null || this.layer.hasDigest(layer);
    }

    /** Match a row relying on no layer, or on a layer the store mounts. */
    #isLayerMounted(column: typeof buildManifest.layer | typeof buildOutput.layer) {
        const digests = this.layer.digests();

        return digests.length === 0 ? isNull(column) : or(isNull(column), inArray(column, digests));
    }

    /** Read a manifest's or image's record: the layer's, complete, else the store's row. */
    async #recorded(
        digest: Digest,
    ): Promise<{ readonly size: number; readonly isComplete: boolean } | undefined> {
        // take a layered manifest or image, which the layer has complete
        const layered = this.layer.head(digest);
        if (layered !== undefined) {
            return { size: layered.size, isComplete: true };
        }

        // read the stored row, complete only while the layer it relies on is mounted
        const [stored] = await this.database
            .select({
                size: buildManifest.size,
                isComplete: buildManifest.isComplete,
                layer: buildManifest.layer,
            })
            .from(buildManifest)
            .where(eq(buildManifest.digest, digest));

        return stored === undefined
            ? undefined
            : {
                  size: stored.size,
                  isComplete: stored.isComplete && this.#isMounted(stored.layer),
              };
    }

    /** Find which blobs lie in the store itself, outside its layer: in its packs. */
    protected async here(digests: readonly Digest[]): Promise<Set<Digest>> {
        return new Set((await this.blobs.placements(digests)).map(({ digest }) => digest));
    }

    /** Find where each blob lies: the layer first, then the store's packs, absent for neither. */
    protected async locate(digests: readonly Digest[]): Promise<Map<Digest, BlobLocation>> {
        // take the layered blobs, then find the others in the packs
        const located = new Map<Digest, BlobLocation>();
        for (const digest of digests) {
            const size = this.layer.size(digest);
            if (size !== undefined) {
                located.set(digest, { kind: "layered", size });
            }
        }
        const packed = digests.filter((digest) => !located.has(digest));
        for (const placement of await this.blobs.placements(packed)) {
            located.set(placement.digest, { kind: "packed", ...placement });
        }

        return located;
    }

    /** Read a range of a located blob: in place from the layer, else from its pack. */
    async *#bytes(
        digest: Digest,
        location: BlobLocation,
        offset = 0,
        length = Number.POSITIVE_INFINITY,
    ): AsyncIterable<Uint8Array> {
        // cut the range from a layered blob's bytes
        if (location.kind === "layered") {
            const bytes = await present(this.layer.read(digest), `the layered blob ${digest}`);
            yield bytes.subarray(offset, Math.min(bytes.byteLength, offset + length));
        }
        // cut the range from a pooled blob's file
        else if (location.kind === "pooled") {
            const bytes = await this.readPooled(location.path);
            yield bytes.subarray(offset, Math.min(bytes.byteLength, offset + length));
        }
        // read the range from its pack through the blob store
        else {
            yield* this.blobs.slicePlaced(location, offset, length);
        }
    }

    /** Stream a stored file or manifest, or a range of it. */
    open(
        file: PackageFile,
        range?: { readonly offset: number; readonly length: number },
    ): ReadableStream<Uint8Array> {
        return range === undefined
            ? this.#stream(file)
            : BuildStore.#readable(this.#slice(file, range.offset, range.length));
    }

    /** Stream a blob from where it lies, refusing a missing one by its file's path. */
    #stream(file: PackageFile): ReadableStream<Uint8Array> {
        return BuildStore.#readable(this.#slice(file, 0, Number.POSITIVE_INFINITY));
    }

    /** Read a range of a blob from where it lies, refusing a missing one by its file's path. */
    async *#slice(file: PackageFile, offset: number, length: number): AsyncIterable<Uint8Array> {
        // read a blob stored here
        const location = (await this.locate([file.digest])).get(file.digest);
        if (location !== undefined) {
            yield* this.#bytes(file.digest, location, offset, length);
        }
        // read it through the first source that has it
        else {
            const source = await this.#sourceOf(file.digest);
            if (source === undefined) {
                throw BuildError.of(
                    "BLOB_NOT_FOUND",
                    `package file '${file.path}' not found: blob '${file.digest}' is missing`,
                );
            }
            yield* source.#slice(file, offset, length);
        }
    }

    /** Parse JSON bytes, refusing invalid UTF-8. */
    static #json(bytes: Uint8Array<ArrayBuffer>): unknown {
        return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    }

    /** Read a manifest another store sent, refusing it with each issue's path and message. */
    static #manifest(digest: Digest, bytes: Uint8Array<ArrayBuffer>): BuildManifest {
        // read its JSON, refusing other bytes
        let value: unknown;
        try {
            value = BuildStore.#json(bytes);
        } catch (error) {
            throw BuildError.of("MANIFEST_INVALID", `build '${digest}' is invalid: not JSON`, {
                cause: error,
            });
        }

        // read the manifest, refusing it with each issue's path and message
        const parsed = BuildManifest.safeParse(value);
        if (!parsed.success) {
            const issues = parsed.error.issues.map(
                (issue: schema.Issue) => `${issue.path.join(".")}: ${issue.message}`,
            );
            throw BuildError.of(
                "MANIFEST_INVALID",
                `build '${digest}' is invalid: '${issues.join("; ")}'`,
                { cause: parsed.error },
            );
        }

        return parsed.data;
    }

    /** Lease and store blobs, refusing bytes of another digest. */
    async #verify(blobs: readonly StoredObject[]): Promise<void> {
        await Promise.all(
            blobs.map(async ({ digest, bytes }) => {
                if ((await Digest.of(bytes, this.environment.crypto)) !== digest) {
                    throw BuildError.of(
                        "DIGEST_INVALID",
                        `object is invalid: does not match its digest '${digest}'`,
                    );
                }
            }),
        );
    }

    /** Store blobs in one pack, leased until the store's lease ends. */
    async #put(blobs: readonly StoredObject[]): Promise<void> {
        await this.blobs.put(
            blobs.map(({ digest, bytes }) => ({
                digest,
                size: bytes.byteLength,
                open: async () => BuildStore.#chunks(bytes),
            })),
            this.#lease,
        );
    }

    /** Record stored manifests and images in order, from buffered bytes where given, at once. */
    async #recordObjects(
        objects: readonly Pick<BuildObject, "kind" | "digest">[],
        buffers: ReadonlyMap<Digest, Uint8Array<ArrayBuffer>>,
    ): Promise<void> {
        // read and parse each manifest
        const parsed: {
            readonly digest: Digest;
            readonly bytes: Uint8Array<ArrayBuffer>;
            readonly manifest: BuildManifest;
        }[] = [];
        const sizes = new Map<Digest, number>();
        for (const { digest } of objects.filter((object) => object.kind === "manifest")) {
            const bytes = await this.#bytesOf(digest, buffers);
            const manifest = BuildStore.#manifest(digest, bytes);
            parsed.push({ digest, bytes, manifest });
            sizes.set(digest, bytes.byteLength);
        }

        // refuse a build whose lists the store lacks
        const lists = parsed.flatMap(({ digest, manifest }) =>
            BuildManifest.listFiles(manifest).map((file) => ({ digest, file })),
        );
        const isListed = await this.has(lists.map(({ file }) => file.digest));
        const unlisted = lists.find((_list, index) => isListed[index] !== true);
        if (unlisted !== undefined) {
            throw BuildError.of(
                "MANIFEST_BLOB_INVALID",
                `build '${unlisted.digest}' is invalid: lists '${unlisted.file.path}', which was not uploaded`,
            );
        }

        // read unbuffered list files in one batch, then build each reader once
        const unbuffered = new Map<Digest, PackageFile>();
        for (const { file } of lists) {
            if (!buffers.has(file.digest)) {
                unbuffered.set(file.digest, file);
            }
        }
        const loaded = new Map(buffers);
        if (unbuffered.size > 0) {
            for (const [digest, bytes] of await this.batch([...unbuffered.values()])) {
                loaded.set(digest, bytes);
            }
        }
        const readers = new Map<Digest, BuildReader>();
        for (const { digest, bytes, manifest } of parsed) {
            const stream = async (path: string) => this.#streamList(loaded, readers, digest, path);
            readers.set(
                digest,
                new BuildReader(bytes, stream, this.environment.crypto, this.fileCache, manifest),
            );
        }

        // list each build's files and outputs, refusing a list without its format
        const builds = new Map<Digest, RecordedBuild>();
        for (const [digest, reader] of readers) {
            // refuse duplicate paths
            await reader.check();
            const distributed = await reader.references();
            requireDistinctPaths(distributed);

            // list the files each output runs
            const outputs = await Promise.all(
                Object.entries(reader.manifest.outputs).map(async ([name, output]) => ({
                    name,
                    files: await reader.runFiles([output.runtime]),
                })),
            );
            const runtimes = Object.values(reader.manifest.outputs).map(({ runtime }) => runtime);
            const linked = await reader.linkedFiles(runtimes);
            const size = found(sizes, digest);
            builds.set(digest, { size, files: distinctFiles(distributed), linked, outputs });
        }

        // find which of every listed file lies in the store itself, at once, and which in its layer
        const listed = [...builds.values()].flatMap((build) => [
            ...build.files,
            ...build.outputs.flatMap((output) => output.files),
        ]);
        const digests = [...new Set(listed.map((file) => file.digest))];
        const here = await this.here(digests);
        const isHere = (file: PackageFile) => here.has(file.digest);
        const isLayered = (file: PackageFile) => this.layer.size(file.digest) !== undefined;
        const locate: FileLocator = (files) =>
            files.every((file) => isHere(file) || isLayered(file))
                ? {
                      layer: this.#primaryLayer(
                          files
                              .filter((file) => !isHere(file))
                              .map((file) => this.layer.layerOf(file.digest)),
                      ),
                  }
                : undefined;

        // read each image
        const images: {
            readonly digest: Digest;
            readonly size: number;
            readonly image: BuildImage;
        }[] = [];
        for (const { digest } of objects.filter((object) => object.kind === "image")) {
            const bytes = await this.#bytesOf(digest, buffers);
            images.push({
                digest,
                size: bytes.byteLength,
                image: BuildImage.parse(BuildStore.#json(bytes)),
            });
        }

        // refuse an image listing a build recorded neither here nor before
        const outside = images
            .flatMap(({ image }) => BuildImage.builds(image))
            .filter((build) => !builds.has(build));
        const recorded = await this.#recordedBuilds([...new Set(outside)]);
        for (const { digest, image } of images) {
            const absent = BuildImage.builds(image).find(
                (build) => !builds.has(build) && !recorded.has(build),
            );
            if (absent !== undefined) {
                throw BuildError.of(
                    "MANIFEST_NOT_FOUND",
                    `build '${absent}' of image '${digest}' not found`,
                );
            }
        }

        // record each build whole, else each output whose files are all here, then each image
        await this.database.transaction(async (transaction) => {
            for (const [digest, build] of builds) {
                await BuildStore.#recordBuild(transaction, digest, build, locate);
            }
            for (const { digest, size, image } of images) {
                // record the image over the layer its builds rely on, lower first
                const layer = this.#primaryLayer(
                    BuildImage.builds(image).map((build) => {
                        const written = builds.get(build);

                        return written === undefined
                            ? recorded.get(build)
                            : locate(written.files)?.layer;
                    }),
                );
                await BuildStore.#recordManifest(
                    transaction,
                    digest,
                    size,
                    BuildImage.builds(image),
                    layer,
                );
            }
        });
    }

    /** Record a build in a transaction: whole once every file is here, else each output that is. */
    static async #recordBuild(
        transaction: DatabaseConnection,
        digest: Digest,
        build: RecordedBuild,
        locate: FileLocator,
    ): Promise<void> {
        // record it whole with its files, and the layer holding the ones the store lacks
        const { size } = build;
        const whole = locate(build.files);
        if (whole !== undefined) {
            const referenced = build.files.map((file) => file.digest);
            await BuildStore.#recordManifest(transaction, digest, size, referenced, whole.layer);
        }
        // record its lists and the catalogs here, then each output whose files are all here
        else {
            const linked = build.linked.filter((file) => locate([file]) !== undefined);
            await BuildStore.#reference(transaction, digest, [
                ...new Set(linked.map((file) => file.digest)),
            ]);
            await transaction
                .insert(buildManifest)
                .values({ digest, size, isComplete: false })
                .onConflictDoNothing();
            for (const output of build.outputs) {
                // record an output whose files are here, with the layer holding the ones the store lacks
                const located = locate(output.files);
                if (located === undefined) {
                    continue;
                }
                const referenced = [...new Set(output.files.map((file) => file.digest))];
                await BuildStore.#reference(transaction, digest, referenced);
                await transaction
                    .insert(buildOutput)
                    .values({ manifest: digest, name: output.name, layer: located.layer })
                    .onConflictDoUpdate({
                        target: [buildOutput.manifest, buildOutput.name],
                        set: { layer: located.layer },
                    });
            }
        }
    }

    /** Find which builds the store records, each with the layer it relies on, if any. */
    async #recordedBuilds(digests: readonly Digest[]): Promise<Map<Digest, string | null>> {
        // read the rows a batch at a time
        const recorded = new Map<Digest, string | null>();
        const owned = new Set<Digest>();
        for (let start = 0; start < digests.length; start += BATCH_ROWS) {
            const rows = await this.database
                .select({
                    digest: buildManifest.digest,
                    isComplete: buildManifest.isComplete,
                    layer: buildManifest.layer,
                })
                .from(buildManifest)
                .where(inArray(buildManifest.digest, digests.slice(start, start + BATCH_ROWS)));
            for (const row of rows) {
                recorded.set(row.digest, row.layer);
                if (row.isComplete && row.layer === null) {
                    owned.add(row.digest);
                }
            }
        }

        // use the mounted layer for builds the store does not own
        for (const digest of digests) {
            if (!owned.has(digest) && this.layer.head(digest) !== undefined) {
                recorded.set(digest, this.layer.layerOf(digest) ?? null);
            }
        }

        return recorded;
    }

    /** Read a stored object's bytes, buffered ones first. */
    async #bytesOf(
        digest: Digest,
        buffers: ReadonlyMap<Digest, Uint8Array<ArrayBuffer>>,
    ): Promise<Uint8Array<ArrayBuffer>> {
        const bytes = buffers.get(digest);

        return (
            bytes ??
            new Uint8Array(
                await new Response(BuildStore.#readable(this.blobs.read(digest))).arrayBuffer(),
            )
        );
    }

    /** Stream a list of a pulled build from the buffers, else from this store. */
    async #streamList(
        buffers: ReadonlyMap<Digest, Uint8Array<ArrayBuffer>>,
        readers: ReadonlyMap<Digest, BuildReader>,
        build: Digest,
        path: string,
    ): Promise<ReadableStream<Uint8Array>> {
        const file = present(
            found(readers, build)
                .lists()
                .find((each) => each.path === path),
            `the list ${path} of build ${build}`,
        );
        const bytes = buffers.get(file.digest);

        return bytes === undefined ? this.#stream(file) : new Blob([bytes]).stream();
    }

    /** Store bytes under their digest unless stored, leased for the row recording them. */
    async #write(digest: Digest, bytes: Uint8Array<ArrayBuffer>): Promise<void> {
        await this.blobs.put(
            [{ digest, size: bytes.byteLength, open: async () => BuildStore.#chunks(bytes) }],
            this.#lease,
        );
    }

    /** Require the store to have each file a build's manifest lists. */
    async #requireStored(digest: string, files: readonly PackageFile[]): Promise<void> {
        // find the files the store lacks, refusing the first
        const stored = await this.has(files.map((file) => file.digest));
        const absent = files.find((_file, index) => stored[index] !== true);
        if (absent !== undefined) {
            throw BuildError.of(
                "MANIFEST_BLOB_INVALID",
                `build '${digest}' is invalid: lists '${absent.path}', which was not uploaded`,
            );
        }
    }

    /** Record a whole manifest or image in a transaction: its distinct references, then it. */
    static async #recordManifest(
        transaction: DatabaseConnection,
        digest: Digest,
        size: number,
        referenced: readonly Digest[],
        layer: Digest | null,
    ): Promise<void> {
        await BuildStore.#reference(transaction, digest, referenced);
        await transaction
            .insert(buildManifest)
            .values({ digest, size, isComplete: true, layer })
            .onConflictDoUpdate({ target: buildManifest.digest, set: { isComplete: true, layer } });
    }

    /** Record the blobs a build references, a batch of rows at a time. */
    static async #reference(
        transaction: DatabaseConnection,
        manifest: Digest,
        referenced: readonly Digest[],
    ): Promise<void> {
        for (let start = 0; start < referenced.length; start += BATCH_ROWS) {
            const batch = referenced.slice(start, start + BATCH_ROWS);
            await transaction
                .insert(buildReference)
                .values(batch.map((digest) => ({ manifest, digest })))
                .onConflictDoNothing();
        }
    }

    /** Replace the blobs a root retains. */
    static async replaceRoot(
        transaction: DatabaseConnection,
        name: string,
        digests: ReadonlySet<Digest>,
    ): Promise<void> {
        // read the root's blobs
        const rows = await transaction
            .select({ digest: buildRoot.digest })
            .from(buildRoot)
            .where(eq(buildRoot.name, name));
        const current = new Set(rows.map(({ digest }) => digest));

        // add the new ones and drop the old ones
        const added = [...digests].filter((digest) => !current.has(digest));
        const dropped = [...current].filter((digest) => !digests.has(digest));
        for (let start = 0; start < added.length; start += BATCH_ROWS) {
            const batch = added.slice(start, start + BATCH_ROWS);
            await transaction.insert(buildRoot).values(batch.map((digest) => ({ name, digest })));
        }
        for (let start = 0; start < dropped.length; start += BATCH_ROWS) {
            const batch = dropped.slice(start, start + BATCH_ROWS);
            await transaction
                .delete(buildRoot)
                .where(and(eq(buildRoot.name, name), inArray(buildRoot.digest, batch)));
        }
    }

    /** Stream the chunks of an async iterable, reading one per pull. */
    static #readable(chunks: AsyncIterable<Uint8Array>): ReadableStream<Uint8Array> {
        const iterator = chunks[Symbol.asyncIterator]();

        return new ReadableStream({
            async pull(controller) {
                // enqueue the next chunk, or close after the last
                const next = await iterator.next();
                if (next.done === true) {
                    controller.close();
                } else {
                    controller.enqueue(next.value);
                }
            },
            async cancel() {
                await iterator.return?.();
            },
        });
    }

    /** Read some bytes as one chunk. */
    static async *#chunks(bytes: Uint8Array<ArrayBuffer>): AsyncIterable<Uint8Array> {
        yield bytes;
    }
}

/** A build being recorded: its manifest's size, its distinct files, and each output's run files. */
interface RecordedBuild {
    /** The manifest's size in bytes. */
    readonly size: number;
    /** The distinct files it distributes. */
    readonly files: readonly PackageFile[];
    /** The files runtimes read of it beside a bundle: its lists and catalogs. */
    readonly linked: readonly PackageFile[];
    /** The files each output runs, by name. */
    readonly outputs: readonly { readonly name: string; readonly files: readonly PackageFile[] }[];
}

/** Take the first file of each digest. */
function distinctFiles(list: readonly PackageFile[]): PackageFile[] {
    return [...new Map(list.map((file) => [file.digest, file])).values()];
}

/** Refuse a file list with the reserved manifest path or one path twice. */
function requireDistinctPaths(list: readonly PackageFile[]): void {
    const paths = new Set<string>();
    for (const file of list) {
        if (file.path === MANIFEST_PATH || file.path.startsWith(`${MANIFEST_PATH}/`)) {
            throw BuildError.of(
                "MANIFEST_INVALID",
                `build path '${file.path}' is invalid: reserved`,
            );
        }
        if (paths.has(file.path)) {
            throw BuildError.of(
                "MANIFEST_INVALID",
                `package file '${file.path}' is invalid: a duplicate`,
            );
        }
        paths.add(file.path);
    }
}
