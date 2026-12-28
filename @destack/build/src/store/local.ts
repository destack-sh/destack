import { BLOB_TABLES, blobTable, DATABASE_FORMAT, defineDatabase, inArray, sql } from "@destack/db";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { LocalBlobStorage } from "@destack/bucket/bun";
import { BlobStore } from "@destack/db/database";
import { connectBunSqlite } from "@destack/db/bun";
import { type Environment, type FileSystem, FileSystemError } from "@destack/environment";
import { PackageError } from "@destack/package/error";
import { type PackageFile, PackagePath } from "@destack/package/file";
import { BuildBundle } from "../bundle/bundle.ts";
import { BATCH_ROWS, type BlobLocation, BuildStore } from "./store.ts";
import { buildLocation, LOCAL_BUILD_STORE_TABLES } from "./table.ts";
import { BuildObject } from "./object.ts";
import { TarballEntry } from "@destack/package/archive";
import { CACHE_MILLISECONDS, USE_MILLISECONDS } from "../cache/cache.ts";
import type { BuildTreeCache } from "../dependency/tree.ts";
import { COMPILER_CACHE_KEY } from "../cache/fingerprint.ts";
import { BuildError } from "../error/index.ts";
import {
    BuildHost,
    BuildReader,
    ImportMap,
    BuildImage,
    LOADED_RUNTIMES,
    MANIFEST_PATH,
    BuildLayer,
    type BuildLayerBundle,
    LAYER_BLOBS,
    LAYER_CACHE_KEY,
    LAYER_INDEX,
    BuildLayerIndex,
    type BuildLayerMachine,
} from "@destack/package/manifest";
import { BuildTree, BuildTreePackage, TREE_CACHE_KEY } from "../dependency/tree.ts";
import { Digest, found, Identifier, JsonValue, present, schema, Uuid } from "@destack/schema";
import { TelemetryScope } from "@destack/telemetry";
import { Runtime } from "@destack/package/runtime";

/** The URL prefix a layer names its builds' modules below. */
const LAYER_BASE = "/";

/** The most bytes of a Worker's static asset, as Cloudflare's Workers limits state: 25 MiB. */
const MAXIMUM_ASSET_BYTES = 25 * 1024 * 1024;

/** The directory below a store's directory with its blobs, by digest. */
const FILES_DIRECTORY = "files";

/** The database file of a standalone store, which indexes its blobs. */
const DATABASE_FILE = "store.db";

/** The directory below a store's directory with the dependency trees of its builds, by manifest. */
const TREES_DIRECTORY = "trees";

/** The directory below a store's directory with each realized tree's directories, by its inputs. */
const REALIZED_DIRECTORY = "realized";

/** The packages of a realized tree by name, their directories relative to the store inside it. */
const RealizedTree = schema.object({
    packages: schema.record(schema.string(), BuildTreePackage),
    roots: schema.array(schema.string()),
});

/** The directory below a store's directory with each process's temporary files, by process. */
const TEMPORARY_DIRECTORY = "tmp";

/** The suffix of the file beside a directory that a process locks while it uses the directory. */
const LOCK_SUFFIX = ".lock";

/** The directory below a store's directory with its whole builds, by digest. */
const POOL_DIRECTORY = "pool";

/** The directory below a store's directory with its cached layers, by their content key. */
const LAYERS_DIRECTORY = "layers";

/** The directory of the blobs the store's cached layers share, by digest. */
const SHARED_BLOBS_DIRECTORY = "layer-blobs";

/** The prefix of a directory's root, forgotten once the directory is gone. */
const DIRECTORY_ROOT_PREFIX = "directory:";

/** The files placed at once: well below the default limit of 256 open files on macOS. */
const PLACE_BATCH = 64;

/** The file every process using a store locks shared. */
const STORE_LOCK = "store.lock";

/** The file with the time an idle open last collected the store, in milliseconds. */
const COLLECTED_FILE = "collected";

/** How often an idle open collects the store: daily, as Cargo's gc.auto.frequency defaults to. */
const COLLECT_MILLISECONDS = 24 * 60 * 60_000;

/** The most bytes a local store takes with its trees: 10 GiB, about three platforms of builds. */
const MAX_BYTES = 10 * 1024 ** 3;

/** A toolchain version's directory name, as `version` writes it. */
const VERSION_DIRECTORY = /^v\d+\.\d+$/u;

/** The suffix of a version directory renamed aside before recursive removal. */
const REMOVING_SUFFIX = ".removing-";

/** The directory of Destack's caches below the person's cache directory. */
const CACHE_DIRECTORY = "destack";

/** The directory of the person's store below their Destack cache directory. */
const USER_DIRECTORY = "builds";

/** The blobs, database, trees directory and environment of a store on this machine's disk. */
export interface LocalBuildStoreOptions {
    /** The blobs, kept in a directory, whose database declares the store's tables. */
    readonly blobs: BlobStore<LocalBlobStorage>;
    /** The directory with the dependency trees. */
    readonly directory: string;
    /** The environment the store runs in. */
    readonly environment: Environment<"files" | "process" | "host">;
    /** The read-only builds the store reads in place, such as a machine's shipped builds. */
    readonly layer?: BuildLayer;
    /** The directory the store places its dependency trees in, and who prunes them. */
    readonly trees: {
        /** The directory of the trees, one per root. */
        readonly directory: string;
        /** Who deletes dropped builds' trees: this store, or the owner of shared trees. */
        readonly pruning: "owned" | "shared";
    };
}

/** A file a store writes to a path. */
export interface FilePlacement {
    /** The file, by its path and digest. */
    readonly file: Pick<PackageFile, "path" | "digest">;
    /** The path it is written to. */
    readonly destination: string;
}

/** A store of builds on this machine's disk, its blobs in a directory, which processes share. */
export class LocalBuildStore
    extends BuildStore<Environment<"files" | "process" | "host">, LocalBlobStorage>
    implements AsyncDisposable
{
    /** The directory with the store's blobs, database and trees. */
    readonly directory: string;
    /** The directory of the dependency trees its builds are materialized in, one per manifest. */
    readonly trees: string;
    /** Who deletes dropped builds' trees: this store, or the owner of shared trees. */
    readonly #pruning: LocalBuildStoreOptions["trees"]["pruning"];
    /** The directory of the realized trees' records, by the digest of their inputs. */
    readonly realized: string;
    /** The roots being placed now, by path, which a view shares. */
    readonly #placing: Map<string, Promise<void>>;
    /** Cached immutable tree metadata for this store, which a view shares. */
    readonly treeCache: BuildTreeCache;
    /** What disposal releases: the database the store opened, and a temporary store's directory. */
    readonly #disposables: AsyncDisposableStack;
    /** The store that renews the builds' retention, absent when this one does. */
    readonly #maintainer: LocalBuildStore | undefined;
    /** The builds a view used, renewed by its maintainer once the view closes. */
    readonly #used = new Set<Digest>();
    /** Digests whose leases were checked recently in this store, by check timestamp. */
    readonly #renewed = new Map<Digest, number>();
    /** The directory this process writes temporary files in, which its views share. */
    readonly #temporary: string;

    /** Store builds in a directory's blobs indexed in a database, and what disposal releases. */
    private constructor(
        options: LocalBuildStoreOptions,
        disposables: AsyncDisposableStack,
        maintainer: LocalBuildStore | undefined,
    ) {
        // store the blobs, the database, the trees, the disposables and the store renewing retention
        super(options);
        this.directory = options.directory;
        this.trees = options.trees.directory;
        this.#pruning = options.trees.pruning;
        this.realized = join(options.directory, REALIZED_DIRECTORY);
        this.#temporary =
            maintainer === undefined
                ? join(options.directory, TEMPORARY_DIRECTORY, Uuid.v4(options.environment.random))
                : maintainer.#temporary;
        this.#placing =
            maintainer === undefined ? new Map<string, Promise<void>>() : maintainer.#placing;
        this.treeCache =
            maintainer === undefined
                ? {
                      authored: new Map(),
                      installations: new Map(),
                      packages: new Map(),
                  }
                : maintainer.treeCache;
        this.#disposables = disposables;
        this.#maintainer = maintainer;
    }

    /** The database of a store on a machine's disk, which locates its pooled builds' files. */
    static override readonly database = defineDatabase({
        name: "builds",
        tables: [...LOCAL_BUILD_STORE_TABLES, ...BLOB_TABLES],
    });

    /** Take the trees a store places below its own directory and prunes itself. */
    static ownedTrees(directory: string): LocalBuildStoreOptions["trees"] {
        return { directory: join(directory, TREES_DIRECTORY), pruning: "owned" };
    }

    /** Store builds in blobs and an opened database, their trees below a directory. */
    static async of(options: LocalBuildStoreOptions): Promise<LocalBuildStore> {
        return await LocalBuildStore.#create(options, new AsyncDisposableStack());
    }

    /** Store a directory's builds, creating the directory of their trees. */
    static async #create(
        options: LocalBuildStoreOptions,
        disposables: AsyncDisposableStack,
        maintainer?: LocalBuildStore,
    ): Promise<LocalBuildStore> {
        // create the trees directory and this process's temporary directory, which a view shares
        const store = new LocalBuildStore(options, disposables, maintainer);
        await options.environment.files.mkdir(store.trees, { recursive: true });
        if (maintainer === undefined) {
            await store.#openTemporary(disposables);
        }

        return store;
    }

    /** Delete ended processes' temporary directories, then lock this process's until disposal. */
    async #openTemporary(disposables: AsyncDisposableStack): Promise<void> {
        // delete what ended processes left
        const { files } = this.environment;
        await files.mkdir(dirname(this.#temporary), { recursive: true });
        await this.#deleteEndedTemporaries();

        // lock this process's temporary directory
        const lock = `${this.#temporary}${LOCK_SUFFIX}`;
        const held = await files.lock(lock, "exclusive");

        // create it once locked, removing both on disposal
        await files.mkdir(this.#temporary);
        disposables.defer(async () => {
            // wait for the placements under way
            await Promise.allSettled(this.#placing.values());

            // remove the directory and the lock
            await files.remove(this.#temporary, { recursive: true, force: true });
            await files.remove(lock, { force: true });
            await held.close();
        });
    }

    /** Delete the temporary directories of ended processes: unlocked, or without a lock. */
    async #deleteEndedTemporaries(): Promise<void> {
        const { files } = this.environment;
        const temporaries = dirname(this.#temporary);
        for (const name of await LocalBuildStore.#entries(temporaries, files)) {
            // delete a directory without a lock, as a live process locks before creating its directory
            if (!name.endsWith(LOCK_SUFFIX)) {
                const lock = join(temporaries, `${name}${LOCK_SUFFIX}`);
                if (!(await files.exists(lock))) {
                    await files.remove(join(temporaries, name), { recursive: true, force: true });
                }
            }
            // delete a directory and its lock once no live process holds the lock
            else {
                const ended = await files.tryLock(join(temporaries, name), "exclusive");
                if (ended !== undefined) {
                    const directory = join(temporaries, name.slice(0, -LOCK_SUFFIX.length));
                    await files.remove(directory, { recursive: true, force: true });
                    await files.remove(join(temporaries, name), { force: true });
                    await ended.close();
                }
            }
        }
    }

    /** Open a standalone store in a directory: its blobs, and its database migrated. */
    static async #openDirectory(
        directory: string,
        trees: LocalBuildStoreOptions["trees"],
        environment: Environment<"files" | "process" | "host">,
        disposables: AsyncDisposableStack,
        maintainer?: LocalBuildStore,
    ): Promise<LocalBuildStore> {
        // open the blobs, then the database, closed on disposal
        const storage = await LocalBlobStorage.open(join(directory, FILES_DIRECTORY), environment, {
            synchronous: "off",
        });
        const file = join(directory, DATABASE_FILE);
        const isNew = !(await environment.files.exists(file));
        const database = await connectBunSqlite(file, LocalBuildStore.database, { environment });
        disposables.defer(() => database.close());

        // migrate it in the log's scope, or in a new store id for a new store
        const scope = isNew ? Identifier.create("store", environment) : await database.log.scope();
        await database.migrate(LocalBuildStore.database.tables, { scope });
        const blobs = new BlobStore({ storage, database, environment });

        return await LocalBuildStore.#create(
            { blobs, directory, environment, trees },
            disposables,
            maintainer,
        );
    }

    /** View this store's directory through another environment, this store renewing retention. */
    async view(
        environment: Environment<"files" | "process" | "host">,
        scheduler?: Environment["scheduler"],
    ): Promise<LocalBuildStore> {
        // release this store after the view, as one operation of the scheduler's world
        const disposables = new AsyncDisposableStack();
        disposables.defer(() =>
            scheduler === undefined
                ? this.#release(view)
                : scheduler.run(() => this.#release(view)),
        );
        const trees = { directory: this.trees, pruning: this.#pruning };
        const view = await LocalBuildStore.#openDirectory(
            this.directory,
            trees,
            environment,
            disposables,
            this,
        );

        return view;
    }

    /** Renew the builds a closed view used, then close this store. */
    async #release(view: LocalBuildStore): Promise<void> {
        for (const digest of view.#used) {
            await this.use([digest]);
        }
        await this[Symbol.asyncDispose]();
    }

    /** Store a build, retaining it a week past this use. */
    override async put(...stored: Parameters<BuildStore["put"]>): Promise<Digest> {
        const digest = await super.put(...stored);
        await this.use([digest]);

        return digest;
    }

    /** Open a stored build, retaining it a week past this use, as a cache does. */
    override async contents(digest: Digest): Promise<BuildReader> {
        await this.use([digest]);

        return super.contents(digest);
    }

    /** Open stored builds at once, leasing them a week past this use. */
    override async readers(digests: readonly Digest[]): Promise<Map<Digest, BuildReader>> {
        await this.use(digests);

        return super.readers(digests);
    }

    /** Lease stored builds a week on once a day they are used, retaining them and their files. */
    async use(digests: readonly Digest[]): Promise<void> {
        // record the uses for the maintaining store to renew once this view closes
        if (this.#maintainer !== undefined) {
            for (const digest of digests) {
                this.#used.add(digest);
            }

            return;
        }

        // renew each lease a day or more old, skipping layered builds and digests checked recently
        const now = this.environment.clock.now();
        const leasing = digests.filter((digest) => {
            if (this.layer.head(digest) !== undefined) {
                return false;
            }
            const checkedAt = this.#renewed.get(digest);

            return checkedAt === undefined || now - checkedAt >= USE_MILLISECONDS;
        });
        for (let start = 0; start < leasing.length; start += BATCH_ROWS) {
            const batch = leasing.slice(start, start + BATCH_ROWS);
            const leased = await this.database
                .select({ digest: blobTable.digest, until: blobTable.leasedUntil })
                .from(blobTable)
                .where(inArray(blobTable.digest, batch));
            for (const { digest, until } of leased) {
                if (until - CACHE_MILLISECONDS <= now - USE_MILLISECONDS) {
                    await this.lease(Digest.parse(digest), new Date(now + CACHE_MILLISECONDS));
                }
            }
            // clear the recent-check map once it exceeds the bound
            if (this.#renewed.size > 4096) {
                this.#renewed.clear();
            }
            for (const digest of batch) {
                this.#renewed.set(digest, now);
            }
        }
    }

    /** Root some builds by a directory, until the directory is gone. */
    async rootDirectory(directory: string, manifests: ReadonlySet<Digest>): Promise<void> {
        await this.retain(`${DIRECTORY_ROOT_PREFIX}${directory}`, manifests);
    }

    /** Create a directory to write in on the blobs' volume, removed when the store closes. */
    async makeTemporaryDirectory(prefix: string): Promise<string> {
        // create a fresh directory below this process's temporary directory
        const { files, random } = this.environment;
        const directory = join(this.#temporary, `${prefix}${Uuid.v4(random)}`);
        await files.mkdir(directory, { recursive: true });

        return directory;
    }

    /** Store a build written in a directory the store consumes, pooling the directory whole. */
    move(directory: string, signal?: AbortSignal): Promise<Digest> {
        return this.scope.span("destack.build.move", {}, () => this.#move(directory, signal));
    }

    /** Pool a written build's directory unless the store has it, then remove what is left. */
    async #move(directory: string, signal: AbortSignal | undefined): Promise<Digest> {
        // open the build where it was written, trusting the digests its writer listed
        const { files, crypto } = this.environment;
        const source = await BuildReader.openDirectory(directory, files, crypto, this.fileCache);
        const build = await source.digest();
        const references = await source.references();
        const digest = await this.store(
            source,
            () => this.#pool(directory, build, references),
            signal,
        );

        // remove the directory, which is left when the store had the build
        await files.remove(directory, { recursive: true, force: true });

        return digest;
    }

    /** Move a written build's directory into the pool, then locate each of its files there. */
    async #pool(
        directory: string,
        build: Digest,
        references: readonly PackageFile[],
    ): Promise<void> {
        // move the directory in, leaving the tree another writer moved in first
        const { files } = this.environment;
        const pooled = join(this.pooled, build);
        await files.mkdir(this.pooled, { recursive: true });
        await files.rename(directory, pooled).catch(async (error: unknown) => {
            if (!(await files.exists(join(pooled, MANIFEST_PATH)))) {
                throw error;
            }
        });

        // locate each file in the tree in one transaction, a batch of rows at a time
        await this.database.transaction(async (transaction) => {
            for (let start = 0; start < references.length; start += BATCH_ROWS) {
                const batch = references.slice(start, start + BATCH_ROWS);
                await transaction
                    .insert(buildLocation)
                    .values(batch.map(({ path, digest, size }) => ({ build, path, digest, size })))
                    .onConflictDoNothing();
            }
        });
    }

    /** Find where each blob lies: the layer, then the packs, then the pooled builds' trees. */
    protected override async locate(
        digests: readonly Digest[],
    ): Promise<Map<Digest, BlobLocation>> {
        // take the layered and packed blobs
        const located = await super.locate(digests);
        const loose = [...new Set(digests.filter((digest) => !located.has(digest)))];

        // find the others in the pooled builds, the first location each
        for (let start = 0; start < loose.length; start += BATCH_ROWS) {
            const rows = await this.database
                .select({
                    digest: buildLocation.digest,
                    build: buildLocation.build,
                    path: buildLocation.path,
                    size: buildLocation.size,
                })
                .from(buildLocation)
                .where(inArray(buildLocation.digest, loose.slice(start, start + BATCH_ROWS)));
            for (const { digest, build, path, size } of rows) {
                if (!located.has(digest)) {
                    located.set(digest, {
                        kind: "pooled",
                        path: join(this.pooled, build, path),
                        size,
                    });
                }
            }
        }

        return located;
    }

    /** Find which blobs lie in the store itself: in its packs or its pooled builds. */
    protected override async here(digests: readonly Digest[]): Promise<Set<Digest>> {
        // take the packed blobs, then find the others in the pooled builds
        const here = await super.here(digests);
        const loose = [...new Set(digests.filter((digest) => !here.has(digest)))];
        for (let start = 0; start < loose.length; start += BATCH_ROWS) {
            const rows = await this.database
                .selectDistinct({ digest: buildLocation.digest })
                .from(buildLocation)
                .where(inArray(buildLocation.digest, loose.slice(start, start + BATCH_ROWS)));
            for (const { digest } of rows) {
                here.add(Digest.parse(digest));
            }
        }

        return here;
    }

    /** Read a pooled file from its build's tree. */
    protected override readPooled(path: string): Promise<Uint8Array<ArrayBuffer>> {
        return this.environment.files.readFile(path);
    }

    /** The directory of the store's whole builds on disk by digest, for trees and import maps. */
    get pooled(): string {
        return join(this.directory, POOL_DIRECTORY);
    }

    /** Write images with their bundles and attachments to a machine's layer, over its last one. */
    writeLayer(
        images: readonly Digest[],
        bundles: readonly Digest[],
        directory: string,
        machine: BuildLayerMachine,
    ): Promise<void> {
        return this.scope.span("destack.build.write_layer", {}, async () => {
            const last = await this.#last(directory);
            const history = last.nextHistory(bundles, this.environment.clock.now());
            await this.#writeLayer(images, bundles, directory, machine, last, history);
        });
    }

    /** Open the layer a write replaces, empty before the first or after one of another layout. */
    async #last(directory: string | undefined): Promise<BuildLayer> {
        // read the index
        const { files } = this.environment;
        const text =
            directory === undefined
                ? undefined
                : await files
                      .readTextFile(join(directory, LAYER_INDEX))
                      .catch(FileSystemError.absent);
        if (directory === undefined || text === undefined) {
            return BuildLayer.empty(this.environment.telemetry);
        }

        // open a layer of this layout
        const { cacheKey } = schema.looseObject({ cacheKey: schema.int() }).parse(JSON.parse(text));

        return cacheKey === LAYER_CACHE_KEY
            ? await BuildLayer.open(directory, this.environment)
            : BuildLayer.empty(this.environment.telemetry);
    }

    /** Link a path to a target, replacing another link or a directory written there. */
    async link(target: string, path: string): Promise<void> {
        // leave a link to the target, and replace a link to another, even a dangling one, or a written directory
        const { files } = this.environment;
        const status = await files.lstat(path).catch(FileSystemError.absent);
        if (status !== undefined) {
            const isLinked = status.kind === "symlink" && (await files.readLink(path)) === target;
            if (isLinked) {
                return;
            }

            // remove a directory, which a rename cannot replace
            if (status.kind === "directory") {
                await files.remove(path, { recursive: true });
            }
        }

        // rename a new link into place, as another process may link the path at once
        const written = `${path}.${Uuid.v7(this.environment)}`;
        await files.symlink(target, written);
        await files.rename(written, path);
    }

    /** Write a computer layer once in the store's layers, after the last one of a path if any. */
    async cacheLayer(
        images: readonly Digest[],
        bundles: readonly Digest[],
        path?: string,
    ): Promise<string> {
        // take the images and bundles in one order, so a layer's identity is their sets
        images = [...new Set(images)].toSorted();
        bundles = [...new Set(bundles)].toSorted();

        // reuse an existing layer
        const { files, crypto } = this.environment;
        const attachments = [...(await this.#attachments(images))];
        const last = await this.#last(path);
        const history = last.nextHistory(bundles, this.environment.clock.now());
        const key = await Digest.json(
            {
                cacheKey: LAYER_CACHE_KEY,
                releases: images,
                bundles,
                attachments,
                history,
            },
            crypto,
        );
        const directory = join(this.directory, LAYERS_DIRECTORY, key);
        if (await files.exists(directory)) {
            return directory;
        }

        // write it in this process's temporary directory over the shared blobs, then move it in, leaving one another process moved in first
        const written = await this.makeTemporaryDirectory("layer-");
        const shared = join(this.directory, SHARED_BLOBS_DIRECTORY);
        await files.mkdir(shared, { recursive: true });
        await this.link(shared, join(written, LAYER_BLOBS));
        await files.mkdir(dirname(directory), { recursive: true });
        await this.scope.span("destack.build.write_layer", {}, () =>
            this.#writeLayer(images, bundles, written, "computer", last, history),
        );
        await files.rename(written, directory).catch(async (error: unknown) => {
            if (!FileSystemError.is(error, "FILE_EXISTS")) {
                throw error;
            }
            await files.remove(written, { recursive: true });
        });

        return directory;
    }

    /** Link a path to the cached layer of some images, rooting them while the path exists. */
    async linkLayer(
        images: readonly Digest[],
        bundles: readonly Digest[],
        path: string,
    ): Promise<string> {
        // link the path to the layer of the images and bundles, after the one it links
        const layer = await this.cacheLayer(images, bundles, path);
        await this.link(layer, path);

        // root the images under the path, so a collection keeps their layer while the link exists
        await this.rootDirectory(path, new Set(images));

        return layer;
    }

    /** Remove the blobs a layer directory no longer lists, and partial writes a writer left. */
    async pruneLayer(directory: string): Promise<void> {
        // open the layer's index and table
        const { files } = this.environment;
        const layer = await BuildLayer.open(directory, this.environment);

        // remove each blob the table does not list
        const blobs = join(directory, LAYER_BLOBS);
        for (const entry of await files.readDirectory(blobs)) {
            const isListed = Digest.is(entry.name) && layer.has(entry.name);
            if (!isListed) {
                const path = join(blobs, entry.name);
                this.scope.log.info("destack.build.store.removed", {
                    "destack.build.path": path,
                    "destack.build.reason": "unlisted_layer_blob",
                });
                await files.remove(path, { force: true });
            }
        }
    }

    /** List each image's own attachments, leaving out bundle and source map files. */
    async #attachments(images: readonly Digest[]): Promise<Map<Digest, PackageFile[]>> {
        // read each image's attachments outside its bundles and source maps
        const attachments = new Map<Digest, PackageFile[]>();
        for (const image of images) {
            const attached = await this.attachments(image);
            attachments.set(
                image,
                attached.filter(
                    (file) => !BuildBundle.isPath(file.path) && !BuildStore.isMapPath(file.path),
                ),
            );
        }

        return attachments;
    }

    /** Write what a machine runs as blobs named by their digests, the index last. */
    async #writeLayer(
        digests: readonly Digest[],
        bundles: readonly Digest[],
        directory: string,
        machine: BuildLayerMachine,
        last: BuildLayer,
        history: BuildLayerIndex["history"],
    ): Promise<void> {
        // read each image
        const images = new Map<Digest, BuildImage>();
        for (const digest of digests) {
            images.set(digest, await this.image(digest));
        }

        // list each bundle's link and files by digest, without the source maps a cloud layer drops
        const attached = new Set<Digest>();
        const elsewhere = new Set<Digest>();
        const links: BuildLayerBundle[] = [];
        for (const digest of bundles) {
            const bundle = await BuildBundle.read(digest, this);
            links.push({
                digest,
                runtime: bundle.runtime,
                linkage: bundle.linkage,
                images: [...bundle.images],
            });

            // leave a bundle of a runtime that an application does not run to the toolchain
            const isRun =
                machine !== "application" || BuildLayer.runtimes(machine).includes(bundle.runtime);
            for (const file of bundle.files()) {
                (isRun ? attached : elsewhere).add(file.digest);
            }
        }

        // list each image's attachments, except bundle files
        const attachments = await this.#attachments(digests);
        for (const file of [...attachments.values()].flat()) {
            attached.add(file.digest);
        }

        // keep the blobs already written whole, as content-addressed names never change
        const { files } = this.environment;
        const blobs = join(directory, LAYER_BLOBS);
        await files.mkdir(blobs, { recursive: true });
        const names = (await files.readDirectory(blobs)).map((entry) => entry.name);
        const written = new Set(names.filter((name) => Digest.is(name)));

        // open every build's reader over its lists, read in one batch, as a push reads its graph first
        const builds = new Set([...images.values()].flatMap((image) => BuildImage.builds(image)));
        const readers = await this.#listed(builds);
        const contents = async (digest: Digest) =>
            readers.get(digest) ?? (await this.contents(digest));
        const store = {
            isShipped: () => false,
            heads: (targets: readonly Digest[]) => this.heads(targets),
            image: (digest: Digest) => this.image(digest),
            contents,
        };

        // list the objects a pull of the images for the machine's runtimes reads
        const runtimes = BuildLayer.runtimes(machine);
        const roots = [...images.keys()].map((digest) => ({ kind: "image", digest }) as const);
        const objects = await BuildObject.runtime(store, roots, runtimes);
        const wanted = new Set(
            objects.filter((object) => object.kind === "file").map((object) => object.digest),
        );

        // read the modules each image's root reaches on the runtimes loading modules by import, for a cloud layer
        const isWhole = machine === "computer";
        const reached = new Set<string>();
        for (const image of machine === "cloud" ? images.values() : []) {
            for (const runtime of runtimes.filter((each) => LOADED_RUNTIMES.has(each))) {
                const map = await BuildImage.imports(image, runtime, LAYER_BASE, contents);
                const root = await contents(image.root);
                const modules = await ImportMap.modules(
                    map,
                    LAYER_BASE,
                    runtime,
                    await root.entries(runtime),
                    contents,
                );
                for (const name of modules.keys()) {
                    reached.add(name);
                }
            }
        }

        // take each build's stored manifest bytes, and list the runnable files it wants by digest and size
        const sizes: BuildLayerIndex["builds"] = {};
        const manifests = new Map<Digest, Uint8Array<ArrayBuffer>>();
        const needed = new Map<Digest, number>();
        const external = new Map<Digest, number>();
        const listed = new Map<Digest, PackageFile[]>();
        for (const { digest } of objects.filter((object) => object.kind === "manifest")) {
            const reader = await contents(digest);
            manifests.set(digest, reader.bytes);
            sizes[digest] = reader.bytes.byteLength;

            // take the build's files, whole for a computer, else without what the machine's layer drops
            const distributed = await reader.references();
            listed.set(digest, distributed);
            const unreached =
                machine === "cloud" ? await reader.unused(distributed, reached) : new Set<Digest>();
            const outputs = Object.values(reader.manifest.outputs);
            const isShipped = (path: string) => {
                const output = outputs.find((each) => path.startsWith(`${each.directory}/`));

                return output === undefined || BuildLayer.ships(machine, output, path);
            };
            const added = distributed
                .filter((file) => isWhole || wanted.has(file.digest))
                .filter((file) => !unreached.has(file.digest))
                .filter((file) => isShipped(file.path) && !BuildLayer.isNative(file.path));
            for (const file of added) {
                needed.set(file.digest, file.size);
            }

            // leave an application's other files to the toolchain
            for (const file of machine === "application" ? distributed : []) {
                if (!BuildLayer.isNative(file.path)) {
                    external.set(file.digest, file.size);
                }
            }
        }

        // keep the files of the bundles open pages still load, at the sizes the last layer records
        const replaced = new Set<Digest>();
        for (const { digest } of history) {
            const bundle = await BuildBundle.layered(digest, last, this.environment.crypto);
            for (const file of bundle.files()) {
                const size = present(last.size(file.digest), `the size of '${file.path}'`);
                needed.set(file.digest, size);
                replaced.add(file.digest);
            }
        }

        // take the attached blobs' sizes in one lookup
        const unsized = [...attached].filter((digest) => !needed.has(digest));
        for (const [digest, size] of await this.sizes(unsized)) {
            needed.set(digest, size);
        }
        for (const [digest, size] of await this.sizes([...elsewhere])) {
            external.set(digest, size);
        }

        // refuse a file over an asset's limit
        for (const [digest, size] of needed) {
            if (machine === "cloud" && size > MAXIMUM_ASSET_BYTES) {
                throw BuildError.of(
                    "ASSET_INVALID",
                    `asset '${digest}' is invalid: its '${String(size)}' bytes exceed a Worker asset's '${String(MAXIMUM_ASSET_BYTES)}'`,
                );
            }
        }

        // write each missing manifest under this write's partial name, then move it into place
        const write = Uuid.v4(this.environment.random);
        const partial = (digest: Digest) => join(blobs, `${digest}.${write}.partial`);
        const missingManifests = [...manifests].filter(([digest]) => !written.has(digest));
        for (let start = 0; start < missingManifests.length; start += PLACE_BATCH) {
            await Promise.all(
                missingManifests
                    .slice(start, start + PLACE_BATCH)
                    .map(async ([digest, manifest]) => {
                        await files.writeFile(partial(digest), manifest);
                        await files.rename(partial(digest), join(blobs, digest));
                    }),
            );
        }

        // clone each missing file under a partial name, a replaced one from the last layer
        const missing = [...needed.keys()].filter((digest) => !written.has(digest));
        const kept = missing.filter((digest) => replaced.has(digest));
        const stored = missing.filter((digest) => !replaced.has(digest));
        for (let start = 0; start < kept.length; start += PLACE_BATCH) {
            await Promise.all(
                kept.slice(start, start + PLACE_BATCH).map(async (digest) => {
                    const path = present(await last.file(digest), `the replaced file '${digest}'`);
                    await files.copyFile(path, partial(digest));
                }),
            );
        }
        await this.place(
            stored.map((digest) => ({
                file: { path: `${LAYER_BLOBS}/${digest}`, digest },
                destination: partial(digest),
            })),
        );

        // move them into place in batches
        for (let start = 0; start < missing.length; start += PLACE_BATCH) {
            await Promise.all(
                missing
                    .slice(start, start + PLACE_BATCH)
                    .map((digest) => files.rename(partial(digest), join(blobs, digest))),
            );
        }

        // write the index
        const placed = [...needed].map(([digest, size]) => ({ digest, size }));
        const outside = [...external]
            .filter(([digest]) => !needed.has(digest) && !manifests.has(digest))
            .map(([digest, size]) => ({ digest, size }));
        await BuildLayer.writeIndex(
            directory,
            images,
            await BuildHost.of(
                [...images.values()],
                async (digest) => (await contents(digest)).manifest,
            ),
            links,
            history,
            attachments,
            sizes,
            listed,
            machine,
            placed,
            outside,
            files,
        );
    }

    /** Open builds' readers over their manifests and lists, read in two batches. */
    async #listed(builds: Iterable<Digest>): Promise<Map<Digest, BuildReader>> {
        // open every build over its manifest bytes, read in one batch
        const lists = new Map<Digest, Uint8Array<ArrayBuffer>>();
        const readers = new Map<Digest, BuildReader>();
        for await (const { digest, bytes } of this.#blobsOf([...builds])) {
            let opened: Promise<BuildReader> | undefined;
            const reader: BuildReader = new BuildReader(
                bytes,
                async (path, signal) => {
                    // serve a batched list, else read the file through the store's reader
                    const file = await reader.file(path);
                    const listed = lists.get(file.digest);
                    if (listed !== undefined) {
                        return new Blob([listed]).stream();
                    }
                    opened ??= this.contents(digest);

                    return await (await opened).stream(path, signal);
                },
                this.environment.crypto,
                this.fileCache,
            );
            readers.set(digest, reader);
        }

        // read the lists a layer's write reads in another
        const digests = [...readers.values()].flatMap(({ manifest }) => {
            const { files, outputs } = manifest.lists;

            return [files, ...Object.values(outputs)].map((list) => list.digest);
        });
        for await (const { digest, bytes } of this.#blobsOf([...new Set(digests)])) {
            lists.set(digest, bytes);
        }

        return readers;
    }

    /** Read blobs here whole, in one batch per run of them. */
    async *#blobsOf(
        digests: readonly Digest[],
    ): AsyncIterable<{ readonly digest: Digest; readonly bytes: Uint8Array<ArrayBuffer> }> {
        const objects = digests.map((digest) => ({ kind: "file" as const, digest }));
        for await (const entry of this.read(objects)) {
            const { digest } = BuildObject.parse(entry.path);
            yield { digest, bytes: await TarballEntry.bytes(entry) };
        }
    }

    /** Write a build into the store's layered builds once, unless another writer did first. */
    async #writePooled(reader: BuildReader, build: string): Promise<void> {
        // leave a build the pool has
        const { files } = this.environment;
        if (await files.exists(join(build, MANIFEST_PATH))) {
            return;
        }

        // write it in this process's temporary directory, then move it in
        await files.mkdir(dirname(build), { recursive: true });
        const staging = await this.makeTemporaryDirectory("pooled-");
        try {
            // write every file, as trees and import maps of any runtime read the pooled build
            await this.#writeDirectory(reader, join(staging, "build"), await reader.references());
            await files.rename(join(staging, "build"), build).catch(async (error: unknown) => {
                if (!(await files.exists(join(build, MANIFEST_PATH)))) {
                    throw error;
                }
            });
        } finally {
            await files.remove(staging, { recursive: true, force: true });
        }
    }

    /** Clone some files of a build into a new directory, its manifest last. */
    async #writeDirectory(
        reader: BuildReader,
        directory: string,
        selected: readonly PackageFile[],
    ): Promise<void> {
        // require a new directory
        const { files } = this.environment;
        await files.mkdir(directory);
        await this.place(
            selected.map((file) => ({
                file,
                destination: join(directory, PackagePath.parse(file.path)),
            })),
        );

        // write the manifest last, as stored, so the build is readable only once complete
        await files.writeFile(join(directory, MANIFEST_PATH), reader.bytes, { createNew: true });
    }

    /** Lay out the tree an image runs on a runtime over the layer's builtins, once each. */
    tree(image: BuildImage, runtime: Runtime): Promise<BuildTree> {
        return this.scope.span("destack.build.tree", {}, async () => {
            return await this.#tree(image, runtime);
        });
    }

    /** Open the tree realized for an image's inputs, else realize it and record it. */
    async #tree(image: BuildImage, runtime: Runtime): Promise<BuildTree> {
        // open the tree the same image, runtime and layer realized before
        const { files, crypto, random } = this.environment;
        const inputs = {
            format: TREE_CACHE_KEY,
            image,
            runtime,
            ...(this.layer.digest === undefined ? {} : { layer: this.layer.digest }),
        };
        const record = join(this.realized, `${await Digest.json(inputs, crypto)}.json`);
        const text = await files.readTextFile(record).catch(FileSystemError.absent);
        const recorded =
            text === undefined ? undefined : RealizedTree.safeParse(JSON.parse(text)).data;
        if (recorded !== undefined) {
            const packages = Object.fromEntries(
                Object.entries(recorded.packages).map(([name, entry]) => [
                    name,
                    { ...entry, directory: resolve(this.directory, entry.directory) },
                ]),
            );
            const roots = recorded.roots.map((root) => resolve(this.directory, root));
            const tree = BuildTree.of(packages, [], roots);
            if (await tree.isPlaced(files)) {
                return tree;
            }
        }

        // link host builtins and realize the tree, then record its packages and roots relative inside the store
        const tree = await this.#realize(await this.host(image), runtime);
        const packages = Object.fromEntries(
            Object.entries(tree.packages).map(([name, entry]) => [
                name,
                { ...entry, directory: this.#relative(entry.directory) },
            ]),
        );
        const roots = (await tree.roots(files)).map((root) => this.#relative(root));
        const saved = { packages, roots };

        // write the record by renaming a complete file into place
        const written = `${record}.${Uuid.v4(random)}`;
        await files.mkdir(this.realized, { recursive: true });
        await files.writeTextFile(written, JSON.stringify(saved));
        await files.rename(written, record);

        return tree;
    }

    /** Write a path relative to the store when inside it, else as given. */
    #relative(path: string): string {
        const inside = relative(this.directory, path);

        return inside === ".." || inside.startsWith("../") || isAbsolute(inside) ? path : inside;
    }

    /** Place the builds an image runs with. */
    async #realize(image: BuildImage, runtime: Runtime): Promise<BuildTree> {
        // read builds from the store, refusing one it lacks
        const find = async (needed: Digest) => {
            const stored = await this.find(needed);
            if (stored === undefined) {
                throw BuildError.of(
                    "DEPENDENCY_INVALID",
                    `build '${needed}' of image root '${image.root}' is invalid: missing from the store`,
                );
            }

            return stored;
        };

        // take what the image loads, each name as the image resolves it
        const closure = await BuildImage.loads(image, runtime, find, "export");
        const releases = await BuildImage.releases(image, (digest) => this.get(digest));
        const resolveName = (build: Digest, name: string) => BuildImage.resolve(image, build, name);

        return await BuildTree.materialize(this, releases, resolveName, this.trees, {
            kind: "run",
            runtime,
            closure,
        });
    }

    /** Place a tree's root once among the trees placing it at the same time. */
    placeRoot(root: string, place: () => Promise<void>): Promise<void> {
        // share the placement under way, forgetting it once it ends
        const placing =
            this.#placing.get(root) ?? place().finally(() => this.#placing.delete(root));
        this.#placing.set(root, placing);

        return placing;
    }

    /** Write files to paths, cloning stored blobs and the layer's files. */
    async place(placements: readonly FilePlacement[]): Promise<void> {
        // create each directory once
        const { files } = this.environment;
        const directories = new Set(placements.map(({ destination }) => dirname(destination)));
        for (const directory of [...directories].toSorted()) {
            await files.mkdir(directory, { recursive: true });
        }

        // find where each file lies, refusing one the store lacks
        const located = await this.locate(placements.map(({ file }) => file.digest));
        const missing = placements.find(({ file }) => !located.has(file.digest));
        if (missing !== undefined) {
            throw BuildError.of(
                "BLOB_NOT_FOUND",
                `package file '${missing.file.path}' not found: blob '${missing.file.digest}' is missing`,
            );
        }

        // clone each file a batch at a time
        for (let start = 0; start < placements.length; start += PLACE_BATCH) {
            await Promise.all(
                placements.slice(start, start + PLACE_BATCH).map(({ file, destination }) => {
                    const location = found(located, file.digest);

                    return location.kind === "layered"
                        ? this.placeLayered(file, destination, files)
                        : location.kind === "pooled"
                          ? files.copyFile(location.path, destination)
                          : this.blobs.storage.copy(location, destination);
                }),
            );
        }
    }

    /** Pool a whole build once among the store's layered builds, returning its directory. */
    async pool(reader: BuildReader): Promise<string> {
        const pooled = join(this.pooled, await reader.digest());
        await this.#writePooled(reader, pooled);

        return pooled;
    }

    /** Forget deleted directories' roots, collect, then delete deleted builds' trees. */
    async #collectIdle(
        options: { readonly maxBytes?: number; readonly retain?: "budget" | "roots" } = {},
    ): Promise<void> {
        // forget each root of a directory that no longer exists
        for (const name of (await this.roots()).keys()) {
            const directory = name.startsWith(DIRECTORY_ROOT_PREFIX)
                ? name.slice(DIRECTORY_ROOT_PREFIX.length)
                : undefined;
            if (directory !== undefined && !(await this.environment.files.exists(directory))) {
                await this.forget(name);
            }
        }

        // delete what ended processes and blob writes left
        const { files } = this.environment;
        await this.#deleteEndedTemporaries();
        await this.blobs.storage.clean();

        // retain only explicit roots, or drop expired entries and fit the size budget
        if (options.retain === "roots") {
            await this.cache.pruneUnrooted();
        } else {
            await this.cache.expire();
            await this.cache.evict(options.maxBytes ?? MAX_BYTES);
            await this.prune();
        }

        // delete the layers listing a build the store no longer has
        const layers = join(this.directory, LAYERS_DIRECTORY);
        const kept: BuildLayer[] = [];
        for (const entry of await LocalBuildStore.#entries(layers, files)) {
            const text = await files
                .readTextFile(join(layers, entry, LAYER_INDEX))
                .catch(FileSystemError.absent);
            const written =
                text === undefined ? undefined : JsonValue.object(JsonValue.parse(text));
            const index =
                written === undefined ? undefined : BuildLayerIndex.safeParse(written).data;
            const builds = Object.keys(index?.builds ?? {}).map((each) => Digest.parse(each));
            const isComplete =
                index !== undefined && (await this.has(builds)).every((isStored) => isStored);
            if (isComplete) {
                kept.push(await BuildLayer.open(join(layers, entry), this.environment));
            } else {
                const path = join(layers, entry);
                const reason = index === undefined ? "invalid_layer" : "missing_layer_build";
                this.scope.log.info("destack.build.store.removed", {
                    "destack.build.path": path,
                    "destack.build.reason": reason,
                });
                await files.remove(path, { recursive: true, force: true });
            }
        }

        // delete the shared blobs no kept layer lists
        const shared = join(this.directory, SHARED_BLOBS_DIRECTORY);
        for (const name of await LocalBuildStore.#entries(shared, files)) {
            const isListed =
                Digest.is(name) && kept.some((layer) => layer.size(name) !== undefined);
            if (!isListed) {
                const path = join(shared, name);
                this.scope.log.info("destack.build.store.removed", {
                    "destack.build.path": path,
                    "destack.build.reason": "unlisted_shared_blob",
                });
                await files.remove(path, { force: true });
            }
        }

        // compact the store database once more than a quarter of its pages are free
        await this.#vacuumIfSparse();
    }

    /** Reclaim dead SQLite pages when more than a quarter of the store database is free. */
    async #vacuumIfSparse(): Promise<void> {
        // read the database's total and free page counts
        const [pagesRow] = await this.database.execute(
            sql.raw("PRAGMA page_count"),
            schema.object({ page_count: schema.number() }),
        );
        const [freeRow] = await this.database.execute(
            sql.raw("PRAGMA freelist_count"),
            schema.object({ freelist_count: schema.number() }),
        );
        const pages = present(pagesRow, "SQLite PRAGMA page_count").page_count;
        const free = present(freeRow, "SQLite PRAGMA freelist_count").freelist_count;
        if (pages > 0 && free * 4 > pages) {
            await this.database.executeScript("VACUUM", new Set());
        }
    }

    /** Count the bytes the store takes: its blobs, and the builds its trees and pool copy. */
    override async size(): Promise<number> {
        // read the builds its own trees and the pool lay out, which the store still has
        const { files } = this.environment;
        const trees =
            this.#pruning === "owned" ? await LocalBuildStore.#entries(this.trees, files) : [];
        const pooled = await LocalBuildStore.#entries(this.pooled, files);
        const laid = [
            ...trees.map((name) => BuildTree.manifestOf(name)),
            ...pooled.map((name) => Digest.safeParse(name).data),
        ];
        const kept = await this.#stored(laid);

        // add each laid-out copy's files to the blobs, once per build
        const bytes = new Map<Digest, number>();
        let total = await this.blobs.size();
        for (const digest of laid) {
            if (digest !== undefined && kept.has(digest)) {
                const counted = bytes.get(digest) ?? (await this.#bytes(digest));
                bytes.set(digest, counted);
                total += counted;
            }
        }

        return total;
    }

    /** Delete what nothing retains, with the trees and pooled copies of dropped builds. */
    override async prune(): Promise<void> {
        // delete the blobs nothing retains
        await super.prune();

        // delete its own trees of the builds whose manifests the store no longer has, whole or in part
        const { files } = this.environment;
        const entries = this.#pruning === "owned" ? await files.readDirectory(this.trees) : [];
        const trees = entries
            .filter((entry) => entry.kind === "directory")
            .map((entry) => ({
                name: entry.name,
                manifest: BuildTree.manifestOf(entry.name),
            }));
        const manifests = await this.#stored(trees.map((tree) => tree.manifest));
        for (const tree of trees) {
            if (tree.manifest === undefined || !manifests.has(tree.manifest)) {
                const path = join(this.trees, tree.name);
                this.scope.log.info("destack.build.store.removed", {
                    "destack.build.path": path,
                    "destack.build.reason": "unretained_tree",
                });
                await this.#remove(path);
            }
        }

        // delete interrupted records, records of earlier formats, and those whose directories are gone
        for (const name of await LocalBuildStore.#entries(this.realized, files)) {
            const path = join(this.realized, name);
            const recorded = name.endsWith(".json")
                ? RealizedTree.safeParse(JSON.parse(await files.readTextFile(path))).data
                : undefined;
            const isWhole = await Promise.all(
                Object.values(recorded?.packages ?? {}).map((entry) =>
                    files.exists(resolve(this.directory, entry.directory)),
                ),
            );
            if (recorded === undefined || isWhole.includes(false)) {
                this.scope.log.info("destack.build.store.removed", {
                    "destack.build.path": path,
                    "destack.build.reason": "stale_realized_tree",
                });
                await files.remove(path, { force: true });
            }
        }

        // delete the pooled builds the store no longer has, and what interrupted writes left
        const pooled = (await LocalBuildStore.#entries(this.pooled, files)).map((name) => ({
            name,
            digest: Digest.safeParse(name).data,
        }));
        const kept = await this.#stored(pooled.map((entry) => entry.digest));
        for (const entry of pooled) {
            if (entry.digest === undefined || !kept.has(entry.digest)) {
                const path = join(this.pooled, entry.name);
                this.scope.log.info("destack.build.store.removed", {
                    "destack.build.path": path,
                    "destack.build.reason": "unretained_pooled_build",
                });
                await this.#remove(path);
            }
        }
    }

    /** Remove a directory whose name counts as whole, moving it away first. */
    async #remove(path: string): Promise<void> {
        // move it to the process's temporary files, then remove it
        const { files } = this.environment;
        const directory = await this.makeTemporaryDirectory("removed-");
        await files.rename(path, join(directory, basename(path)));
        await files.remove(directory, { recursive: true, force: true });
    }

    /** Count the bytes of a stored build's files, which a tree or the pool copies. */
    async #bytes(digest: Digest): Promise<number> {
        // skip builds of an older manifest format left in the cache across format bumps
        try {
            const reader = await super.contents(digest);
            const references = await reader.references();

            return references.reduce((total, file) => total + file.size, 0);
        } catch (error) {
            if (PackageError.is(error, "BUILD_INVALID")) {
                return 0;
            }
            throw error;
        }
    }

    /** List a directory's entries by name, none for a directory that does not exist. */
    static async #entries(directory: string, files: FileSystem): Promise<string[]> {
        const entries = await files.readDirectory(directory).catch(FileSystemError.absent);

        return (entries ?? []).map((entry) => entry.name);
    }

    /** Find which of some blobs the store has, at once, leaving out absent digests. */
    async #stored(digests: readonly (Digest | undefined)[]): Promise<ReadonlySet<Digest>> {
        const given = digests.filter((digest) => digest !== undefined);
        const isStored = await this.has(given);

        return new Set(given.filter((_digest, index) => isStored[index] === true));
    }

    /** Collect an idle store once due or forced, recording when it did. */
    async #collectIdleIfDue(
        path: string,
        options: {
            readonly maxBytes?: number;
            readonly retain?: "budget" | "roots";
            readonly isForced?: boolean;
        } = {},
    ): Promise<void> {
        // read when the store last collected, never for a new store
        const { files, clock } = this.environment;
        const now = clock.now();
        const collected = (await files.exists(path))
            ? schema.int().parse(Number(await files.readTextFile(path)))
            : undefined;

        // collect immediately when forced, else once the day since passed
        if (
            options.isForced === true ||
            collected === undefined ||
            now - collected >= COLLECT_MILLISECONDS
        ) {
            await this.#collectIdle(options);
            await files.writeTextFile(path, String(now));
        }
    }

    /** Open the store below a directory, sharing it with the other processes that have it open. */
    static async open(
        root: string,
        environment: Environment<"files" | "process" | "host">,
    ): Promise<LocalBuildStore> {
        // hold the version lock only until store.lock is acquired shared so opening never blocks other opens
        const { files } = environment;
        const disposables = new AsyncDisposableStack();
        let location: string;
        const held = await files.lock(await LocalBuildStore.#lockFile(root, files), "exclusive");
        try {
            location = await LocalBuildStore.#location(root, files);
            // initialize a new store's database under the exclusive lock so concurrent opens share one scope
            const databaseFile = join(location, DATABASE_FILE);
            if (!(await files.exists(databaseFile))) {
                const database = await connectBunSqlite(databaseFile, LocalBuildStore.database, {
                    environment,
                });
                let isMigrated = false;
                try {
                    const scope = Identifier.create("store", environment);
                    await database.migrate(LocalBuildStore.database.tables, { scope });
                    isMigrated = true;
                } finally {
                    await database.close();
                    if (!isMigrated) {
                        await files.remove(databaseFile, { force: true });
                    }
                }
            }
            const shared = await files.lock(join(location, STORE_LOCK), "shared");
            disposables.defer(() => shared.close());
        } catch (error) {
            await disposables.disposeAsync();
            throw error;
        } finally {
            await held.close();
        }

        // open the store directory while holding the shared store lock
        try {
            return await LocalBuildStore.#openDirectory(
                location,
                LocalBuildStore.ownedTrees(location),
                environment,
                disposables,
            );
        } catch (error) {
            // release the shared lock and whatever opened once opening fails
            await disposables.disposeAsync();
            throw error;
        }
    }

    /** Collect the store below a directory when due or forced, removing old idle stores. */
    static async collect(
        root: string,
        environment: Environment<"files" | "process" | "host">,
        options: {
            readonly maxBytes?: number;
            readonly retain?: "budget" | "roots";
            readonly isForced?: boolean;
        } = {},
    ): Promise<void> {
        // remove the idle stores of other toolchain versions, and any interrupted removals
        const { files } = environment;
        for (const name of await LocalBuildStore.#entries(root, files)) {
            if (VERSION_DIRECTORY.test(name) && name !== LocalBuildStore.version) {
                await LocalBuildStore.#removeIdle(join(root, name), environment);
            } else if (name.includes(REMOVING_SUFFIX)) {
                await files.remove(join(root, name), { recursive: true, force: true });
            }
        }

        // skip the collection while another process opens, collects or has the store open
        const opening = await files.tryLock(
            await LocalBuildStore.#lockFile(root, files),
            "exclusive",
        );
        if (opening === undefined) {
            return;
        }
        const location = await LocalBuildStore.#location(root, files);
        const idle = await files.tryLock(join(location, STORE_LOCK), "exclusive");
        try {
            // collect the store alone, when forced or a day after its last collection
            if (idle !== undefined) {
                await using store = await LocalBuildStore.#openDirectory(
                    location,
                    LocalBuildStore.ownedTrees(location),
                    environment,
                    new AsyncDisposableStack(),
                );
                await store.#collectIdleIfDue(join(location, COLLECTED_FILE), options);
            }
        } finally {
            await idle?.close();
            await opening.close();
        }
    }

    /** Remove a store's directory and its lock unless open or rooted by a directory in use. */
    static async #removeIdle(
        directory: string,
        environment: Environment<"files" | "process" | "host">,
    ): Promise<void> {
        // lock it as opens and collections do, and skip a store in use
        const { files } = environment;
        const lock = `${directory}${LOCK_SUFFIX}`;
        const opening = await files.tryLock(lock, "exclusive");
        let idle =
            opening === undefined
                ? undefined
                : await files.tryLock(join(directory, STORE_LOCK), "exclusive");
        let staged: string | undefined;
        try {
            // keep a store a directory still roots builds in
            if (idle !== undefined) {
                const scope = TelemetryScope.of(import.meta.destack.package, environment.telemetry);
                const rooted = await LocalBuildStore.#liveRoot(directory, environment);
                if (rooted !== undefined) {
                    scope.log.info("destack.build.store.kept", {
                        "destack.build.path": directory,
                        "destack.build.root": rooted,
                    });
                }
                // rename the store aside atomically while locked, then remove its lock
                else {
                    scope.log.info("destack.build.store.removed", {
                        "destack.build.path": directory,
                        "destack.build.reason": "idle_version",
                    });
                    await idle.close();
                    idle = undefined;
                    staged = `${directory}${REMOVING_SUFFIX}${Uuid.v7(environment)}`;
                    await files.rename(directory, staged);
                    await files.remove(lock, { force: true });
                }
            }
        } finally {
            await idle?.close();
            await opening?.close();
        }

        // remove the renamed store outside the locks so an interruption never leaves a partial store
        if (staged !== undefined) {
            await files.remove(staged, { recursive: true, force: true });
        }
    }

    /** Find a directory that still roots builds in a store, or a symlink pointing inside it. */
    static async #liveRoot(
        directory: string,
        environment: Environment<"files" | "process" | "host">,
    ): Promise<string | undefined> {
        // skip stores without a database
        const { files } = environment;
        const file = join(directory, DATABASE_FILE);
        if (!(await files.exists(file))) {
            return undefined;
        }

        // read the store's directory roots without migrating an older or newer database
        const database = await connectBunSqlite(file, LocalBuildStore.database, { environment });
        let rows: readonly { readonly name: string }[];
        try {
            const [table] = await database.execute(
                sql.raw(
                    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'destack__build__root'",
                ),
                schema.object({ name: schema.string() }),
            );
            if (table === undefined) {
                return undefined;
            }
            rows = await database.execute(
                sql.raw(
                    `SELECT DISTINCT name FROM destack__build__root WHERE name LIKE '${DIRECTORY_ROOT_PREFIX}%'`,
                ),
                schema.object({ name: schema.string() }),
            );
        } finally {
            await database.close();
        }

        // find the first rooted path in use
        const real = await files.realPath(directory);
        for (const row of rows) {
            const path = row.name.slice(DIRECTORY_ROOT_PREFIX.length);
            const status = await files.lstat(path).catch(FileSystemError.absent);
            // take a directory as it is
            if (status?.kind === "directory") {
                return path;
            }
            // take a symlink that targets inside this store
            else if (status?.kind === "symlink") {
                const target = await files.realPath(path).catch(FileSystemError.absent);
                if (target !== undefined) {
                    const inside = relative(real, target);
                    if (!inside.startsWith("..") && !isAbsolute(inside)) {
                        return path;
                    }
                }
            }
        }

        return undefined;
    }

    /** Find the lock file beside this toolchain's store below a root, creating the root. */
    static async #lockFile(root: string, files: FileSystem): Promise<string> {
        await files.mkdir(root, { recursive: true });

        return `${join(root, LocalBuildStore.version)}${LOCK_SUFFIX}`;
    }

    /** Find the directory of this toolchain's store below a root, creating it. */
    static async #location(root: string, files: FileSystem): Promise<string> {
        // separate the stores by the compiler's cache key and the database format
        const directory = join(root, LocalBuildStore.version);
        await files.mkdir(directory, { recursive: true });

        return await files.realPath(directory);
    }

    /** The name of this toolchain's version directory below a store's root. */
    static get version(): string {
        return `v${String(COMPILER_CACHE_KEY)}.${String(DATABASE_FORMAT.current)}`;
    }

    /** Open the person's store, in their cache directory. */
    static async user(
        environment: Environment<"files" | "process" | "host">,
    ): Promise<LocalBuildStore> {
        return await LocalBuildStore.open(await LocalBuildStore.userRoot(environment), environment);
    }

    /** Find the person's Destack cache directory, honoring DESTACK_CACHE_DIRECTORY. */
    static async cacheDirectory(environment: Environment<"files" | "process">): Promise<string> {
        // take the cache directory the environment names, as NX_CACHE_DIRECTORY does, else the person's
        const { DESTACK_CACHE_DIRECTORY: named } = environment.process.variables;
        if (named === "") {
            throw BuildError.of(
                "CACHE_DIRECTORY_INVALID",
                "DESTACK_CACHE_DIRECTORY is invalid: empty",
            );
        }

        return named ?? join(await environment.files.cacheDirectory(), CACHE_DIRECTORY);
    }

    /** Find the person's store root, in their cache directory. */
    static async userRoot(environment: Environment<"files" | "process" | "host">): Promise<string> {
        return join(await LocalBuildStore.cacheDirectory(environment), USER_DIRECTORY);
    }

    /** Open a store of one run's builds, removed on disposal. */
    static async temporary(
        environment: Environment<"files" | "process" | "host">,
    ): Promise<LocalBuildStore> {
        // open a store in a new directory, both released on disposal
        const { files } = environment;
        const temporary = await files.makeTemporaryDirectory("destack-store-");
        const directory = await files.realPath(temporary);
        const disposables = new AsyncDisposableStack();
        disposables.defer(() => files.remove(directory, { recursive: true }));
        const trees = LocalBuildStore.ownedTrees(directory);

        return await LocalBuildStore.#openDirectory(directory, trees, environment, disposables);
    }

    /** Close the database the store opened, removing a temporary store. */
    async [Symbol.asyncDispose](): Promise<void> {
        await this.#disposables.disposeAsync();
    }
}
