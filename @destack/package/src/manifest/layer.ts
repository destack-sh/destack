import type { Environment, FileSystem } from "@destack/environment";
import { PackageFile } from "../file/index.ts";
import { PackageError } from "../error/index.ts";
import { BuildImage } from "./image.ts";
import { BuildManifest } from "./manifest.ts";
import type { PackageOutput } from "./output.ts";
import { ViewDescription } from "./view.ts";
import { Runtime } from "../runtime/index.ts";
import { BuildListCache, BuildReader, MANIFEST_PATH, MAP_SUFFIX } from "./reader.ts";
import { Digest, present, schema } from "@destack/schema";

/** The file of a layer directory indexing its releases, builds and files. */
export const LAYER_INDEX = "index.json";

/** The file of a layer directory listing its files as one table sorted by digest. */
export const LAYER_FILES = "files.bin";

/** The file of a layer directory listing the files each build distributes, sorted by build. */
export const LAYER_REFERENCES = "references.bin";

/**
 * The machines a layer ships builds to, which decides what it drops.
 *
 * A computer compiles against builds as well as running them, so it ships them whole.
 * A cloud machine serves browser pages, public files and stylesheets alone, without source maps.
 */
const LAYER_MACHINES = ["computer", "cloud"] as const;

/** The machine a layer ships builds to. */
export type BuildLayerMachine = (typeof LAYER_MACHINES)[number];

/** The runtimes a computer runs builds on, Bun for its instances and browsers for its views. */
export const COMPUTER_RUNTIMES = ["bun", "browser"] as const satisfies readonly Runtime[];

/** The runtimes whose outputs each machine's layer ships. */
const MACHINE_RUNTIMES: Readonly<Record<BuildLayerMachine, readonly Runtime[]>> = {
    computer: Runtime.options,
    cloud: ["browser"],
};

/** The cache key of a layer's layout: a raise makes every written layer stale. */
export const LAYER_CACHE_KEY = 19;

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

/** A shipped bundle with the link that finds it: its runtime, its images and the bundles below. */
export const BuildLayerBundle = schema.object({
    /** The digest of the bundle's stored form. */
    digest: Digest,
    /** The runtime of its code. */
    runtime: Runtime,
    /** The images it links. */
    images: schema.array(Digest),
    /** The digests of the bundles its imports resolve to. */
    below: schema.array(Digest),
});
/** A shipped bundle with the link that finds it: its runtime, its images and the bundles below. */
export type BuildLayerBundle = schema.Infer<typeof BuildLayerBundle>;

/** The index of a layer directory, written once with it, so opening it reads one file. */
export const BuildLayerIndex = schema.object({
    /** The cache key the layer was written under. */
    cacheKey: schema.literal(LAYER_CACHE_KEY),
    /** The images of the releases the layer ships, each with what it runs. */
    releases: schema.array(Digest),
    /** Each shipped image, by its digest. */
    images: schema.record(Digest, BuildImage),
    /** The shipped bundles, each with its link. */
    bundles: schema.array(BuildLayerBundle),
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

/** The builtin builds a layer ships by package name, and the links of each shipped build. */
type BuildLayerBuiltins = {
    /** The builtin build of each package name. */
    readonly builds: ReadonlyMap<string, Digest>;
    /** The links of each shipped build, from the image that ships it. */
    readonly links: ReadonlyMap<Digest, Readonly<Record<string, Digest>>>;
};

/** Where a layer's files lie: a directory on disk, or the static assets a Worker version ships. */
type BuildLayerSource =
    | {
          /** A directory on disk. */
          readonly kind: "directory";
          /** The directory. */
          readonly directory: string;
          /** The files reading it, and the crypto verifying what they read. */
          readonly environment: Pick<Environment<"files">, "files" | "crypto">;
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
    /** The files each build distributes: rows of build, file and byte count, sorted by build. */
    readonly #references: Uint8Array;
    /** The digest of the index naming the builds the layer ships, absent for an empty layer. */
    readonly digest: Digest | undefined;
    /** The parsed lists of the layer's builds, shared by every reader of them. */
    readonly lists = new BuildListCache();
    /** The parsed manifests of the layer's builds, each read once. */
    readonly #manifests = new Map<Digest, Promise<BuildManifest>>();
    /** The values derived from the layer's files, by the file's digest, then by deriver. */
    readonly #derived = new Map<Digest, WeakMap<object, Promise<unknown>>>();
    /** The builtin builds the layer ships by package name, each with its links, read once. */
    #builtins: Promise<BuildLayerBuiltins> | undefined;

    /** Create a layer from where its files lie and its index. */
    private constructor(
        source: BuildLayerSource | undefined,
        index: BuildLayerIndex,
        files: BuildLayerTable,
        references: Uint8Array,
        digest: Digest | undefined,
    ) {
        // take where the files lie, the index, the two tables and the index's digest
        this.#source = source;
        this.#index = index;
        this.#files = files;
        this.#references = references;
        this.digest = digest;
    }

    /** Make a layer without builds. */
    static empty(): BuildLayer {
        return new BuildLayer(
            undefined,
            {
                cacheKey: LAYER_CACHE_KEY,
                releases: [],
                images: {},
                bundles: [],
                attachments: {},
                builds: {},
                sizes: {},
                machine: "computer",
            },
            new BuildLayerTable(new Uint8Array()),
            new Uint8Array(),
            undefined,
        );
    }

    /** Open the layer a Worker version ships as its static assets, through their binding. */
    static async assets(assets: AssetBinding, crypto: Environment["crypto"]): Promise<BuildLayer> {
        // read the index and the two tables
        const text = await (await BuildLayer.#fetch(assets, LAYER_INDEX)).text();
        const index = BuildLayerIndex.parse(JSON.parse(text));
        const table = await (await BuildLayer.#fetch(assets, LAYER_FILES)).arrayBuffer();
        const references = await (await BuildLayer.#fetch(assets, LAYER_REFERENCES)).arrayBuffer();

        return new BuildLayer(
            { kind: "assets", assets, crypto },
            index,
            new BuildLayerTable(new Uint8Array(table)),
            new Uint8Array(references),
            await Digest.of(text, crypto),
        );
    }

    /** Open the layer in a directory by its index, opening no build. */
    static async open(
        directory: string,
        environment: Pick<Environment<"files">, "files" | "crypto">,
    ): Promise<BuildLayer> {
        // read the index and the two tables
        const { files } = environment;
        const text = await files.readTextFile(files.join(directory, LAYER_INDEX));
        const index = BuildLayerIndex.parse(JSON.parse(text));
        const table = await files.readFile(files.join(directory, LAYER_FILES));
        const references = await files.readFile(files.join(directory, LAYER_REFERENCES));

        return new BuildLayer(
            { kind: "directory", directory, environment },
            index,
            new BuildLayerTable(table),
            references,
            await Digest.of(text, environment.crypto),
        );
    }

    /** Write a layer directory's two tables, then its index of its images and builds. */
    static async writeIndex(
        directory: string,
        images: ReadonlyMap<Digest, BuildImage>,
        bundles: readonly BuildLayerBundle[],
        attachments: ReadonlyMap<Digest, readonly PackageFile[]>,
        builds: BuildLayerIndex["builds"],
        references: ReadonlyMap<Digest, readonly Pick<PackageFile, "digest" | "size">[]>,
        machine: BuildLayerMachine,
        placed: readonly BuildLayerFile[],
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

        // write the file table, then the index last
        await files.writeFile(files.join(directory, LAYER_FILES), BuildLayerTable.encode(placed));
        const index: BuildLayerIndex = {
            cacheKey: LAYER_CACHE_KEY,
            releases: [...images.keys()],
            images: Object.fromEntries(images),
            bundles: [...bundles],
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

    /** Report whether the layer ships a bundle. */
    hasBundle(digest: Digest): boolean {
        return this.#index.bundles.some((bundle) => bundle.digest === digest);
    }

    /** Refuse a build's file the layer dropped: a source map, or an output file. */
    #requireFile(manifest: BuildManifest, path: string): void {
        // refuse a dropped source map
        if (path.endsWith(MAP_SUFFIX)) {
            this.requireMaps(path);
        }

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

    /** Refuse a source map at a path when the layer dropped its source maps. */
    requireMaps(path: string): void {
        if (this.#index.machine === "cloud") {
            throw PackageError.of(
                "SOURCE_MAP_NOT_FOUND",
                `source map '${path}' not found: the cloud layer dropped its source maps`,
            );
        }
    }

    /** Report whether a machine's layer ships an output's file. */
    static ships(
        machine: BuildLayerMachine,
        output: Pick<PackageOutput, "runtime" | "directory" | "views">,
        path: string,
    ): boolean {
        const isShipped = BuildLayer.runtimes(machine).includes(output.runtime);

        return isShipped && (machine !== "cloud" || ViewDescription.isServed(output, path));
    }

    /** List the runtimes whose outputs a machine's layer ships. */
    static runtimes(machine: BuildLayerMachine): readonly Runtime[] {
        return MACHINE_RUNTIMES[machine];
    }

    /** Link the builtins an image leaves to its host to the layer's builds of them. */
    async host(
        image: BuildImage,
        manifest: (digest: Digest) => Promise<BuildManifest>,
    ): Promise<BuildImage> {
        // link each build to the image's builtins it requires unlinked, refusing one the layer lacks
        const { builds: engine, links } = await (this.#builtins ??= this.#readBuiltins());
        const builds: Record<Digest, Readonly<Record<string, Digest>>> = { ...image.builds };
        const pending = BuildImage.builds(image);
        for (const digest of pending) {
            const own = { ...builds[digest] };
            const required = Object.keys((await manifest(digest)).requires);
            const builtins = required.filter((name) => image.builtins.includes(name));
            for (const name of builtins.filter((each) => own[each] === undefined)) {
                const provided = engine.get(name);
                if (provided === undefined) {
                    throw PackageError.of(
                        "BUILD_INVALID",
                        `build '${digest}' is invalid: the layer ships no builtin '${name}' it requires`,
                    );
                }
                own[name] = provided;
            }
            builds[digest] = own;

            // add each newly linked builtin build with its own links
            const added = Object.values(own).filter((linked) => builds[linked] === undefined);
            for (const linked of added) {
                builds[linked] = present(links.get(linked), `the links of build '${linked}'`);
                pending.push(linked);
            }
        }

        return BuildImage.of(image.root, builds);
    }

    /** Read the builtin builds the layer ships by package name, with each shipped build's links. */
    async #readBuiltins(): Promise<BuildLayerBuiltins> {
        // index each shipped image's builds, the builtins among them by package name
        const builds = new Map<string, Digest>();
        const links = new Map<Digest, Readonly<Record<string, Digest>>>();
        for (const release of this.#index.releases) {
            const shipped = present(this.image(release), `the layer's image '${release}'`);
            for (const build of BuildImage.builds(shipped)) {
                links.set(build, BuildImage.links(shipped, build));
                const read = await present(this.manifest(build), `the layer's build '${build}'`);
                if (read.role === "builtin") {
                    builds.set(read.package.name, build);
                }
            }
        }

        return { builds, links };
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
    file(digest: Digest): string | undefined {
        const source = this.#source;
        const located = this.#files.find(digest);

        return source?.kind === "directory" && located !== undefined
            ? source.environment.files.join(source.directory, LAYER_BLOBS, digest)
            : undefined;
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
        return (
            this.#index.sizes[digest] ??
            this.#index.builds[digest] ??
            this.#files.find(digest)?.size
        );
    }

    /** Read a layered build's manifest once, absent for a build outside the layer. */
    manifest(digest: Digest): Promise<BuildManifest> | undefined {
        // answer nothing outside the layer, else take the parse once, forgetting a failed one
        if (!this.hasBuild(digest)) {
            return undefined;
        }
        const known = this.#manifests.get(digest);
        if (known !== undefined) {
            return known;
        }
        const reading = this.#read(digest).then((bytes) => BuildManifest.deserialize(bytes));
        this.#manifests.set(digest, reading);
        reading.catch(() => this.#manifests.delete(digest));

        return reading;
    }

    /** Derive a value from a layered blob once per deriver, absent for a blob outside the layer. */
    derive<Value, Context>(
        digest: Digest,
        deriver: (bytes: Uint8Array<ArrayBuffer>, context: Context) => Promise<Value>,
        context: Context,
    ): Promise<Value> | undefined {
        // answer nothing outside the layer
        const reading = this.read(digest);
        if (reading === undefined) {
            return undefined;
        }

        // take the deriver's value, deriving it once and forgetting a failed derive
        const byDeriver = this.#derived.get(digest) ?? new WeakMap<object, Promise<unknown>>();
        this.#derived.set(digest, byDeriver);
        const known = byDeriver.get(deriver);
        if (known !== undefined) {
            // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- the deriver keeps one value type under its digest
            return known as Promise<Value>;
        }
        const derived = reading.then((bytes) => deriver(bytes, context));
        byDeriver.set(deriver, derived);
        derived.catch(() => byDeriver.delete(deriver));

        return derived;
    }

    /** Read a layered blob whole, absent for one outside the layer. */
    read(digest: Digest): Promise<Uint8Array<ArrayBuffer>> | undefined {
        // serve an image's canonical bytes, else read a manifest or a file where it lies
        const image = this.#index.images[digest];
        const located = this.#files.find(digest);
        if (image !== undefined) {
            return Promise.resolve(BuildImage.serialize(image));
        } else if (this.hasBuild(digest)) {
            return this.#read(digest);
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
        const manifest = await present(this.manifest(digest), `the layered build ${digest}`);
        const reader: BuildReader = new BuildReader(
            manifest,
            async (path, signal) => {
                // stream a layered file by its digest, else through the caller's stream
                const listed = await reader.file(path);
                const located = this.#files.find(listed.digest);
                if (located === undefined) {
                    // refuse a file the layer dropped, else stream it from elsewhere
                    this.#requireFile(manifest, path);

                    return present(missing, `the layered file ${path}`)(path, signal);
                }
                const bytes = await this.#read(located.digest);

                return new Blob([bytes]).stream();
            },
            crypto,
            this.lists,
        );

        return reader;
    }

    /** Read a blob below the layer whole, by its digest. */
    async #read(digest: Digest): Promise<Uint8Array<ArrayBuffer>> {
        const source = present(this.#source, "the files of an empty layer");
        const path = `${LAYER_BLOBS}/${digest}`;

        return source.kind === "directory"
            ? await source.environment.files.readFile(
                  source.environment.files.join(source.directory, path),
              )
            : new Uint8Array(await (await BuildLayer.#fetch(source.assets, path)).arrayBuffer());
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
