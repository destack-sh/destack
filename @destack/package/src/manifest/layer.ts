import {
    type Environment,
    type FileLock,
    type FileSystem,
    FileSystemError,
    type Telemetry,
} from "@destack/environment";
import { PackageFile } from "../file/index.ts";
import { PackageError } from "../error/index.ts";
import { BuildHost } from "./host.ts";
import { BuildImage } from "./image.ts";
import { BuildManifest } from "./manifest.ts";
import type { PackageOutput } from "./output.ts";
import { ViewDescription } from "./view.ts";
import { Runtime } from "../runtime/index.ts";
import { BuildReader, MANIFEST_PATH } from "./reader.ts";
import { BuildFileCache } from "./cache.ts";
import { Digest, present, schema } from "@destack/schema";

/** The file of a layer directory indexing its releases, builds and files. */
export const LAYER_INDEX = "index.json";

/** The file of a layer directory listing its files as one table sorted by digest. */
export const LAYER_FILES = "files.bin";

/** The file of a layer directory listing its external files, which the toolchain has. */
export const LAYER_EXTERNAL = "external.bin";

/** The file of a layer directory listing the files each build distributes, sorted by build. */
export const LAYER_REFERENCES = "references.bin";

/**
 * The machines a layer ships builds to, which decides what it drops.
 *
 * A computer compiles against builds as well as running them, so it ships them whole.
 * An application ships what runs on a computer, and leaves what only compiles to the toolchain.
 * A cloud machine serves browser pages, public files and stylesheets alone, without source maps.
 */
const LAYER_MACHINES = ["computer", "application", "cloud"] as const;

/** The machine a layer ships builds to. */
export type BuildLayerMachine = (typeof LAYER_MACHINES)[number];

/** The runtimes whose outputs each machine's layer ships. */
const MACHINE_RUNTIMES: Readonly<Record<BuildLayerMachine, readonly Runtime[]>> = {
    computer: Runtime.options,
    application: ["bun", "browser"],
    cloud: ["browser"],
};

/** A native library: a Node addon, or a system's shared library. */
const NATIVE_FILE = /\.(?:node|dylib|dll|so(?:\.\d+)*)$/u;

/** The cache key of a layer's layout: a raise makes every written layer stale. */
export const LAYER_CACHE_KEY = 29;

/** The bytes of a file table's header: the row count, a little-endian u32. */
const FILES_HEADER = 4;

/** The bytes of a SHA-256 digest, the first field of a file table's row. */
const DIGEST_BYTES = 32;

/** The bytes of a file table's row: the digest and the byte count. */
const FILE_ROW = DIGEST_BYTES + 4;

/** The bytes of a reference row: the build's digest, the file's digest and its byte count. */
const REFERENCE_ROW = 2 * DIGEST_BYTES + 4;

/** The most bytes a file table's row records for one file, a u32's largest value. */
const MAXIMUM_FILE_BYTES = 0xff_ff_ff_ff;

/** The directory of a layer's files and manifests, each named by its digest. */
export const LAYER_BLOBS = "blobs";

/** How a bundle links the engine: into its own chunks, or from its host's bundle by specifier. */
export const BUNDLE_LINKAGES = ["static", "dynamic"] as const;

/** A shipped bundle with the link that finds it: its runtime, its linkage and its images. */
export const BuildLayerBundle = schema.object({
    /** The digest of the bundle's manifest. */
    digest: Digest,
    /** The runtime of its code. */
    runtime: Runtime,
    /** How it links the engine. */
    linkage: schema.enum(BUNDLE_LINKAGES),
    /** The images it links. */
    images: schema.array(Digest),
});
/** A shipped bundle with the link that finds it: its runtime, its linkage and its images. */
export type BuildLayerBundle = schema.Infer<typeof BuildLayerBundle>;

/** How long a page may stay open on a replaced version: over a weekend. */
export const PAGE_MILLISECONDS = 3 * 24 * 60 * 60_000;

/** The index of a layer directory, written once with it, so opening it reads one file. */
export const BuildLayerIndex = schema.object({
    /** The cache key the layer was written under. */
    cacheKey: schema.literal(LAYER_CACHE_KEY),
    /** The images of the releases the layer ships, each with what it runs. */
    releases: schema.array(Digest),
    /** Each shipped image, by its digest. */
    images: schema.record(Digest, BuildImage),
    /** The host an app's images link to: its builds by package name, and each build's links. */
    host: schema.object({
        builds: schema.record(schema.string(), Digest),
        links: BuildImage.shape.builds,
    }),
    /** The shipped bundles, each with its link. */
    bundles: schema.array(BuildLayerBundle),
    /** The browser bundles of earlier layers which open pages still load, each with its end. */
    history: schema.array(schema.object({ digest: Digest, replacedAt: schema.int() })),
    /** The files attached to each shipped image, such as its npm tarball. */
    attachments: schema.record(Digest, schema.array(PackageFile)),
    /** The byte count of each layered build's manifest, by the manifest's digest. */
    builds: schema.record(Digest, schema.int()),
    /** The byte count of each shipped image's stored form, by the image's digest. */
    sizes: schema.record(Digest, schema.int()),
    /** The machine the layer ships builds to, which decides what it dropped. */
    machine: schema.enum(LAYER_MACHINES),
});
/** The index of a layer directory. */
export type BuildLayerIndex = schema.Infer<typeof BuildLayerIndex>;

/** A layered file below the layer's blobs, named by its digest. */
export interface BuildLayerFile {
    /** The file's digest. */
    readonly digest: Digest;
    /** The file's byte count. */
    readonly size: number;
}

/** A layer's files as one table sorted by digest, searched in place as git's pack indexes are. */
export class BuildLayerTable {
    /** The table: the row count, then the rows. */
    readonly #bytes: Uint8Array;
    /** A view reading the table's u32 fields. */
    readonly #view: DataView;
    /** The number of rows. */
    readonly #count: number;

    /** Read a table a layer wrote. */
    constructor(bytes: Uint8Array) {
        // read the row count from the header, none for an empty table
        this.#bytes = bytes;
        this.#view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        this.#count = bytes.byteLength === 0 ? 0 : this.#view.getUint32(0, true);
    }

    /** Write a table of files sorted by digest. */
    static encode(files: readonly BuildLayerFile[]): Uint8Array<ArrayBuffer> {
        // order the rows by digest, whose hexadecimal order is its bytes' order
        const sorted = files.toSorted((left, right) => (left.digest < right.digest ? -1 : 1));

        // write the count, then each row
        const bytes = new Uint8Array(FILES_HEADER + sorted.length * FILE_ROW);
        const view = new DataView(bytes.buffer);
        view.setUint32(0, sorted.length, true);
        for (const [index, file] of sorted.entries()) {
            // refuse a byte count a row cannot hold
            if (file.size > MAXIMUM_FILE_BYTES) {
                throw PackageError.of(
                    "LAYER_FILE_BROKEN",
                    `the layer cannot list file '${file.digest}': its '${String(file.size)}' bytes exceed a row's u32`,
                );
            }

            // write the digest and the byte count
            const row = FILES_HEADER + index * FILE_ROW;
            bytes.set(Uint8Array.fromHex(file.digest), row);
            view.setUint32(row + DIGEST_BYTES, file.size, true);
        }

        return bytes;
    }

    /** List the files in the order of their digests. */
    files(): readonly BuildLayerFile[] {
        return Array.from({ length: this.#count }, (_, index) => {
            const row = FILES_HEADER + index * FILE_ROW;
            const digest = this.#bytes.subarray(row, row + DIGEST_BYTES).toHex();

            return this.#row(index, Digest.parse(digest));
        });
    }

    /** Find a file by its digest, absent for a file outside the table. */
    find(digest: Digest): BuildLayerFile | undefined {
        // search the sorted digests
        const wanted = Uint8Array.fromHex(digest);
        let low = 0;
        let high = this.#count - 1;
        while (low <= high) {
            const middle = (low + high) >>> 1;
            const order = compareDigest(this.#bytes, FILES_HEADER + middle * FILE_ROW, wanted);
            if (order < 0) {
                low = middle + 1;
            } else if (order > 0) {
                high = middle - 1;
            } else {
                return this.#row(middle, digest);
            }
        }

        return undefined;
    }

    /** Read a row's file: its digest and byte count. */
    #row(index: number, digest: Digest): BuildLayerFile {
        const row = FILES_HEADER + index * FILE_ROW;

        return { digest, size: this.#view.getUint32(row + DIGEST_BYTES, true) };
    }
}

/** Compare the digest at an offset of some bytes with a wanted digest's bytes. */
function compareDigest(bytes: Uint8Array, offset: number, wanted: Uint8Array): number {
    for (let index = 0; index < DIGEST_BYTES; index += 1) {
        const difference = (bytes[offset + index] ?? 0) - (wanted[index] ?? 0);
        if (difference !== 0) {
            return difference;
        }
    }

    return 0;
}

/** The origin a Worker reads its static assets at through their binding, which ignores the host. */
const ASSETS_ORIGIN = "https://assets.invalid";

/** The files a layer leaves to the toolchain. */
export interface ExternalFiles {
    /** Find where a file lies by its digest, absent for one the toolchain lacks. */
    readonly file: (digest: Digest) => string | undefined;
}

/** Where a layer's files lie: a directory on disk, or the static assets a Worker version ships. */
type BuildLayerSource =
    | {
          /** A directory on disk. */
          readonly kind: "directory";
          /** The directory. */
          readonly directory: string;
          /** The files reading it, and the crypto verifying what they read. */
          readonly environment: Pick<Environment<"files">, "files" | "crypto">;
          /** Read the toolchain with the layer's external files, absent for a layer without any. */
          readonly toolchain: (() => Promise<ExternalFiles>) | undefined;
      }
    | {
          /** The static assets a Worker version ships, a layer finding files by digest. */
          readonly kind: "assets";
          /** The assets' binding. */
          readonly assets: AssetBinding;
          /** The crypto verifying what it answers. */
          readonly crypto: Environment["crypto"];
      };

/** The binding of a Worker's static assets, answering a file by its URL's path. */
export interface AssetBinding {
    /** Fetch a file. */
    readonly fetch: (input: string) => Promise<Response>;
}

/** Read-only builds a store reads in place, as Nix substituters and OCI layers lend theirs. */
export class BuildLayer {
    /** Where the layer's files lie, none for an empty layer. */
    readonly #source: BuildLayerSource | undefined;
    /** The index of the layer's releases and builds. */
    readonly #index: BuildLayerIndex;
    /** The table of the layer's files. */
    readonly #files: BuildLayerTable;
    /** The table of the layer's external files, which the toolchain has. */
    readonly #external: BuildLayerTable;
    /** The files each build distributes: rows of build, file and byte count, sorted by build. */
    readonly #references: Uint8Array;
    /** The digest of the index naming the builds the layer ships, absent for an empty layer. */
    readonly digest: Digest | undefined;
    /** The host of the builtins the layer ships, which links an app's images to them. */
    readonly host: BuildHost;
    /** The values read from the layer's files, which layers over the same files share. */
    readonly fileCache: BuildFileCache;

    /** Create a layer from where its files lie and its index. */
    private constructor(
        source: BuildLayerSource | undefined,
        index: BuildLayerIndex,
        files: BuildLayerTable,
        external: BuildLayerTable,
        references: Uint8Array,
        digest: Digest | undefined,
        fileCache: BuildFileCache,
    ) {
        // take where the files lie, the index, the tables, the index's digest and its host
        this.#source = source;
        this.#index = index;
        this.#files = files;
        this.#external = external;
        this.#references = references;
        this.digest = digest;
        this.host = new BuildHost(index.host);
        this.fileCache = fileCache;
    }

    /** Make a layer with its own running reads over the same files and values. */
    fork(): BuildLayer {
        return new BuildLayer(
            this.#source,
            this.#index,
            this.#files,
            this.#external,
            this.#references,
            this.digest,
            this.fileCache.fork(),
        );
    }

    /** Lock a layer in a directory while a process serves it, absent for a layer that is gone. */
    static async lock(directory: string, files: FileSystem): Promise<FileLock | undefined> {
        // lock the directory a link leads to
        const real = await files.realPath(directory).catch(FileSystemError.absent);
        const lock =
            real === undefined
                ? undefined
                : await files
                      .lock(BuildLayer.lockFile(real), "shared")
                      .catch(FileSystemError.absent);
        if (real === undefined || lock === undefined) {
            return undefined;
        }

        // release a layer removed meanwhile
        if (!(await files.exists(files.join(real, LAYER_INDEX)))) {
            await lock.close();

            return undefined;
        }

        return lock;
    }

    /** Name the file beside a layer's directory that its processes lock shared. */
    static lockFile(directory: string): string {
        return `${directory}.lock`;
    }

    /** Make a layer without builds. */
    static empty(telemetry: Pick<Telemetry, "meters" | "finalizers">): BuildLayer {
        return new BuildLayer(
            undefined,
            {
                cacheKey: LAYER_CACHE_KEY,
                releases: [],
                images: {},
                host: { builds: {}, links: {} },
                bundles: [],
                history: [],
                attachments: {},
                builds: {},
                sizes: {},
                machine: "computer",
            },
            new BuildLayerTable(new Uint8Array()),
            new BuildLayerTable(new Uint8Array()),
            new Uint8Array(),
            undefined,
            BuildFileCache.of(telemetry),
        );
    }

    /** Open the layer a Worker version ships as its static assets, through their binding. */
    static async assets(
        assets: AssetBinding,
        environment: Pick<Environment, "crypto" | "telemetry">,
    ): Promise<BuildLayer> {
        // read the index and the two tables
        const { crypto, telemetry } = environment;
        const [text, table, references] = await Promise.all([
            BuildLayer.#fetch(assets, LAYER_INDEX).then((response) => response.text()),
            BuildLayer.#fetch(assets, LAYER_FILES).then((response) => response.arrayBuffer()),
            BuildLayer.#fetch(assets, LAYER_REFERENCES).then((response) => response.arrayBuffer()),
        ]);
        const index = BuildLayerIndex.parse(JSON.parse(text));

        return new BuildLayer(
            { kind: "assets", assets, crypto },
            index,
            new BuildLayerTable(new Uint8Array(table)),
            new BuildLayerTable(new Uint8Array()),
            new Uint8Array(references),
            await Digest.of(text, crypto),
            BuildFileCache.of(telemetry),
        );
    }

    /** Open the layer in a directory by its index, opening no build, over a toolchain. */
    static async open(
        directory: string,
        environment: Pick<Environment<"files">, "files" | "crypto" | "telemetry">,
        toolchain?: () => Promise<ExternalFiles>,
    ): Promise<BuildLayer> {
        // read the index and the tables
        const { files } = environment;
        const [text, table, external, references] = await Promise.all([
            files.readTextFile(files.join(directory, LAYER_INDEX)),
            files.readFile(files.join(directory, LAYER_FILES)),
            files.readFile(files.join(directory, LAYER_EXTERNAL)),
            files.readFile(files.join(directory, LAYER_REFERENCES)),
        ]);
        const index = BuildLayerIndex.parse(JSON.parse(text));

        return new BuildLayer(
            { kind: "directory", directory, environment, toolchain },
            index,
            new BuildLayerTable(table),
            new BuildLayerTable(external),
            references,
            await Digest.of(text, environment.crypto),
            BuildFileCache.of(environment.telemetry),
        );
    }

    /** Write a layer directory's tables, then its index of its images and builds. */
    static async writeIndex(
        directory: string,
        images: ReadonlyMap<Digest, BuildImage>,
        host: BuildHost,
        bundles: readonly BuildLayerBundle[],
        history: BuildLayerIndex["history"],
        attachments: ReadonlyMap<Digest, readonly PackageFile[]>,
        builds: BuildLayerIndex["builds"],
        references: ReadonlyMap<Digest, readonly Pick<PackageFile, "digest" | "size">[]>,
        machine: BuildLayerMachine,
        placed: readonly BuildLayerFile[],
        external: readonly BuildLayerFile[],
        files: FileSystem,
    ): Promise<void> {
        // write each build's distinct referenced files as rows sorted by build, then by file
        const rows = [...references]
            .flatMap(([build, listed]) =>
                [...new Map(listed.map((file) => [file.digest, file])).values()].map((file) => ({
                    build,
                    digest: file.digest,
                    size: file.size,
                })),
            )
            .toSorted((left, right) =>
                `${left.build}${left.digest}` < `${right.build}${right.digest}` ? -1 : 1,
            );
        const table = new Uint8Array(rows.length * REFERENCE_ROW);
        const view = new DataView(table.buffer);
        for (const [index, row] of rows.entries()) {
            // refuse a byte count a row cannot hold
            if (row.size > MAXIMUM_FILE_BYTES) {
                throw PackageError.of(
                    "LAYER_FILE_BROKEN",
                    `the layer cannot list file '${row.digest}': its '${String(row.size)}' bytes exceed a row's u32`,
                );
            }
            table.set(Uint8Array.fromHex(row.build), index * REFERENCE_ROW);
            table.set(Uint8Array.fromHex(row.digest), index * REFERENCE_ROW + DIGEST_BYTES);
            view.setUint32(index * REFERENCE_ROW + 2 * DIGEST_BYTES, row.size, true);
        }
        await files.writeFile(files.join(directory, LAYER_REFERENCES), table);

        // write the tables of the files, then the index last
        await files.writeFile(files.join(directory, LAYER_FILES), BuildLayerTable.encode(placed));
        await files.writeFile(
            files.join(directory, LAYER_EXTERNAL),
            BuildLayerTable.encode(external),
        );
        const index: BuildLayerIndex = {
            cacheKey: LAYER_CACHE_KEY,
            releases: [...images.keys()],
            images: Object.fromEntries(images),
            host: { builds: host.builds, links: host.links },
            bundles: [...bundles],
            history,
            attachments: Object.fromEntries(
                [...attachments].map(([image, attached]) => [image, [...attached]] as const),
            ),
            builds,
            sizes: Object.fromEntries(
                [...images].map(([image, value]) => [
                    image,
                    BuildImage.serialize(value).byteLength,
                ]),
            ),
            machine,
        };
        await files.writeTextFile(files.join(directory, LAYER_INDEX), JSON.stringify(index));
    }

    /** Report whether the layer ships no builds. */
    get isEmpty(): boolean {
        return this.#source === undefined;
    }

    /** List the images of the releases the layer ships, each with what it runs. */
    get releases(): readonly Digest[] {
        return this.#index.releases;
    }

    /** List the shipped bundles, each with its link. */
    get bundles(): readonly BuildLayerBundle[] {
        return this.#index.bundles;
    }

    /** List the browser bundles of earlier layers which open pages still load. */
    get history(): BuildLayerIndex["history"] {
        return this.#index.history;
    }

    /** List the history of the next layer, which ships some bundles from a time on. */
    nextHistory(bundles: readonly Digest[], time: number): BuildLayerIndex["history"] {
        // end the browser bundles now, and leave out those whose pages closed
        const ended = this.bundles
            .filter((bundle) => bundle.runtime === "browser")
            .map(({ digest }) => ({ digest, replacedAt: time }));

        return [...ended, ...this.history].filter(
            ({ digest, replacedAt }) =>
                !bundles.includes(digest) && time - replacedAt < PAGE_MILLISECONDS,
        );
    }

    /** Report whether the layer ships a bundle. */
    hasBundle(digest: Digest): boolean {
        return this.#index.bundles.some((bundle) => bundle.digest === digest);
    }

    /** Refuse a build's file the layer dropped. */
    #requireFile(manifest: BuildManifest, path: string): void {
        // refuse an output file the machine's layer drops
        const { machine } = this.#index;
        const output = Object.values(manifest.outputs).find((each) =>
            path.startsWith(`${each.directory}/`),
        );
        if (output !== undefined && !BuildLayer.ships(machine, output, path)) {
            throw PackageError.of(
                "OUTPUT_NOT_FOUND",
                `output file '${path}' not found: layer of machine '${machine}' drops it`,
            );
        }
    }

    /** Report whether a file is native code, which a layer leaves to the signed toolchain. */
    static isNative(path: string): boolean {
        return NATIVE_FILE.test(path);
    }

    /** Report whether a machine's layer ships an output's file. */
    static ships(
        machine: BuildLayerMachine,
        output: Pick<PackageOutput, "runtime" | "directory" | "views">,
        path: string,
    ): boolean {
        // ship no output of another runtime, an application's pages from its bundles alone, and a
        //  cloud machine's served files
        if (!BuildLayer.runtimes(machine).includes(output.runtime)) {
            return false;
        } else if (machine === "application") {
            return output.runtime !== "browser";
        } else {
            return machine !== "cloud" || ViewDescription.isServed(output, path);
        }
    }

    /** List the runtimes whose outputs a machine's layer ships. */
    static runtimes(machine: BuildLayerMachine): readonly Runtime[] {
        return MACHINE_RUNTIMES[machine];
    }

    /** List a shipped image's attached files. */
    attachments(image: Digest): readonly PackageFile[] {
        return this.#index.attachments[image] ?? [];
    }

    /** Read a shipped image, absent for an image outside the layer. */
    image(digest: Digest): BuildImage | undefined {
        return this.#index.images[digest];
    }

    /** List the files a layered build references, absent for a build outside the layer. */
    references(build: Digest): { readonly digest: Digest; readonly size: number }[] | undefined {
        // answer nothing outside the layer
        if (!this.hasBuild(build)) {
            return undefined;
        }

        // find the build's first row among the rows sorted by build
        const wanted = Uint8Array.fromHex(build);
        const rows = this.#references;
        const count = rows.byteLength / REFERENCE_ROW;
        let low = 0;
        let high = count;
        while (low < high) {
            const middle = (low + high) >>> 1;
            if (compareDigest(rows, middle * REFERENCE_ROW, wanted) < 0) {
                low = middle + 1;
            } else {
                high = middle;
            }
        }

        // read its rows, each a file's digest and byte count
        const view = new DataView(rows.buffer, rows.byteOffset, rows.byteLength);
        const listed: { readonly digest: Digest; readonly size: number }[] = [];
        for (let index = low; index < count; index += 1) {
            const row = index * REFERENCE_ROW;
            if (compareDigest(rows, row, wanted) !== 0) {
                break;
            }
            const file = rows.subarray(row + DIGEST_BYTES, row + 2 * DIGEST_BYTES);
            listed.push({
                digest: Digest.parse(file.toHex()),
                size: view.getUint32(row + 2 * DIGEST_BYTES, true),
            });
        }

        return listed;
    }

    /** List the shipped images listing a build. */
    referrers(digest: Digest): Digest[] {
        return Object.entries(this.#index.images)
            .filter(([, image]) => BuildImage.builds(image).includes(digest))
            .map(([image]) => Digest.parse(image));
    }

    /** List the real directories the layer's files lie in: its own and its blobs'. */
    async directories(): Promise<readonly string[]> {
        // read none for a layer off disk
        const source = this.#source;
        if (source?.kind !== "directory") {
            return [];
        }

        // follow the layer and its blobs to where they lie, as a layer may share its blobs
        const { files } = source.environment;
        const paths = [source.directory, files.join(source.directory, LAYER_BLOBS)];
        const real = await Promise.all(paths.map((path) => files.realPath(path)));

        return [...new Set(real)];
    }

    /** List the layered builds' manifest digests. */
    builds(): readonly Digest[] {
        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- a layer keys its builds by digest
        return Object.keys(this.#index.builds) as Digest[];
    }

    /** Read the build object the layer holds under a digest: a build's manifest or an image. */
    object(
        digest: Digest,
    ): { readonly kind: "manifest" | "image"; readonly digest: Digest } | undefined {
        // a build the layer has by its manifest
        if (this.hasBuild(digest)) {
            return { kind: "manifest", digest };
        }
        // an image the layer lists
        else if (this.image(digest) !== undefined) {
            return { kind: "image", digest };
        }

        return undefined;
    }

    /** Report whether the layer has a build by its manifest's digest. */
    hasBuild(digest: Digest): boolean {
        return Object.hasOwn(this.#index.builds, digest);
    }

    /** Open a layered build by its manifest's digest, absent for a build outside the layer. */
    build(digest: Digest, missing?: BuildReader["stream"]): Promise<BuildReader> | undefined {
        // answer nothing outside the layer
        if (!this.hasBuild(digest)) {
            return undefined;
        }
        return this.#open(digest, missing);
    }

    /** Find where a layered file lies on disk, absent outside the layer or off disk. */
    async file(digest: Digest): Promise<string | undefined> {
        // take a file of a layer on disk alone
        const source = this.#source;
        if (source?.kind !== "directory") {
            return undefined;
        }

        // find it in the layer, else in the toolchain, refusing a toolchain without it
        if (this.#files.find(digest) !== undefined) {
            return source.environment.files.join(source.directory, LAYER_BLOBS, digest);
        } else if (this.#external.find(digest) === undefined) {
            return undefined;
        }
        const file = (await source.toolchain?.())?.file(digest);
        if (file === undefined) {
            throw PackageError.of(
                "LAYER_FILE_BROKEN",
                `the toolchain has no file '${digest}' of the layer`,
            );
        }

        return file;
    }

    /** List the layer's external files, which the toolchain has. */
    external(): readonly BuildLayerFile[] {
        return this.#external.files();
    }

    /** Report whether a blob lies in the layer itself: a manifest's or a file's. */
    has(digest: Digest): boolean {
        return this.hasBuild(digest) || this.#files.find(digest) !== undefined;
    }

    /** Find a file in the layer or among its external ones. */
    #find(digest: Digest): BuildLayerFile | undefined {
        return this.#files.find(digest) ?? this.#external.find(digest);
    }

    /** Describe a layered build's manifest or a layered image, absent for one outside the layer. */
    head(digest: Digest): PackageFile | undefined {
        const size =
            this.hasBuild(digest) || Object.hasOwn(this.#index.images, digest)
                ? this.size(digest)
                : undefined;

        return size === undefined
            ? undefined
            : { path: MANIFEST_PATH, digest, size, mediaType: "application/json" };
    }

    /** Read a layered blob's byte count: an image's, a manifest's or a file's, absent for none. */
    size(digest: Digest): number | undefined {
        return this.#index.sizes[digest] ?? this.#index.builds[digest] ?? this.#find(digest)?.size;
    }

    /** Read a layered build's manifest once, absent for a build outside the layer. */
    manifest(digest: Digest): Promise<BuildManifest> | undefined {
        if (!this.hasBuild(digest)) {
            return undefined;
        }

        const size = present(this.size(digest), `the size of build '${digest}'`);

        return this.fileCache.manifest({ digest, size }, async () =>
            BuildManifest.deserialize(await this.#build(digest)),
        );
    }

    /** Derive a value from a layered blob once per name, absent for a blob outside the layer. */
    derive<Value>(
        digest: Digest,
        name: string,
        derive: (bytes: Uint8Array<ArrayBuffer>) => Promise<Value>,
    ): Promise<Value> | undefined {
        // answer nothing outside the layer
        const size = this.size(digest);
        if (size === undefined) {
            return undefined;
        }

        return this.fileCache.derive({ digest, size }, name, async () =>
            derive(await present(this.read(digest), `the layered blob '${digest}'`)),
        );
    }

    /** Read a layered blob whole, absent for one outside the layer. */
    read(digest: Digest): Promise<Uint8Array<ArrayBuffer>> | undefined {
        // serve an image's canonical bytes, else read a manifest or a file where it lies
        const image = this.#index.images[digest];
        const located = this.#find(digest);
        if (image !== undefined) {
            return Promise.resolve(BuildImage.serialize(image));
        } else if (this.hasBuild(digest)) {
            return this.#build(digest);
        } else if (located !== undefined) {
            return this.#read(located.digest);
        } else {
            return undefined;
        }
    }

    /** Stream a layered blob, absent for one outside the layer. */
    stream(digest: Digest): ReadableStream<Uint8Array> | undefined {
        // read it whole as the stream starts
        const reading = this.read(digest);
        if (reading === undefined) {
            return undefined;
        }

        return new ReadableStream<Uint8Array>({
            async start(controller) {
                controller.enqueue(await reading);
                controller.close();
            },
        });
    }

    /** Open a layered build where it lies, streaming the files it leaves out from elsewhere. */
    async #open(digest: Digest, missing: BuildReader["stream"] | undefined): Promise<BuildReader> {
        // open the build through its manifest
        const source = present(this.#source, "the files of an empty layer");
        const crypto = source.kind === "directory" ? source.environment.crypto : source.crypto;
        const stored = this.hasBuild(digest) ? this.#build(digest) : undefined;
        const reader: BuildReader = new BuildReader(
            await present(stored, `the layered build ${digest}`),
            async (path, signal) => {
                // stream a layered file by its digest, else through the caller's stream
                const listed = await reader.file(path);
                const located = this.#find(listed.digest);
                if (located === undefined) {
                    // refuse a file the layer dropped, else stream it from elsewhere
                    this.#requireFile(reader.manifest, path);

                    return present(missing, `the layered file ${path}`)(path, signal);
                }
                const bytes = await this.#read(located.digest);

                return new Blob([bytes]).stream();
            },
            crypto,
            this.fileCache,
        );

        return reader;
    }

    /** Read the bytes of a build's manifest once. */
    #build(digest: Digest): Promise<Uint8Array<ArrayBuffer>> {
        const size = present(this.size(digest), `the size of build '${digest}'`);

        return this.fileCache.bytes({ digest, size }, () => this.#read(digest));
    }

    /** Read a blob below the layer whole, by its digest. */
    async #read(digest: Digest): Promise<Uint8Array<ArrayBuffer>> {
        const source = present(this.#source, "the files of an empty layer");
        const path = `${LAYER_BLOBS}/${digest}`;

        // fetch an asset
        if (source.kind === "assets") {
            const answer = await BuildLayer.#fetch(source.assets, path);

            return new Uint8Array(await answer.arrayBuffer());
        }
        // read a manifest or a file where it lies
        else {
            const { files } = source.environment;
            const file = this.hasBuild(digest) ? undefined : await this.file(digest);

            return await files.readFile(file ?? files.join(source.directory, path));
        }
    }

    /** Fetch a file of a layer in assets, refusing one they lack. */
    static async #fetch(assets: AssetBinding, path: string): Promise<Response> {
        const response = await assets.fetch(`${ASSETS_ORIGIN}/${path}`);
        if (!response.ok) {
            throw PackageError.of(
                "LAYER_FILE_BROKEN",
                `the layer has no file '${path}': its assets answered ${response.status}`,
            );
        }

        return response;
    }
}
