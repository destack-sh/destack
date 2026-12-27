import { type Crypto, type FileHandle, type FileSystem, Once } from "@destack/environment";
import { Digest, JsonValue, present, schema, Version } from "@destack/schema";
import { PackageFile, PackagePath } from "../file/file.ts";
import { Declaration } from "../graph/declaration.ts";
import { Edge } from "../graph/edge.ts";
import { PackageError } from "../error/index.ts";
import { PackageVersion } from "../definition/package.ts";
import { PackageModule } from "../definition/metadata.ts";
import { MODULE_TYPE } from "./resolution.ts";
import { PackageLocation, BuildManifest } from "./manifest.ts";
import type { Runtime } from "../runtime/runtime.ts";
import { PackageExports, type PackageOutput } from "./output.ts";
import { parseImports } from "./output.ts";
import { DependencyName, PackageJson } from "../definition/index.ts";
import type { BuildFileCache } from "./cache.ts";

/** The path of a build's root manifest beside its files, in stores and running workloads. */
export const MANIFEST_PATH = "manifest.json";

/** The file a package declares its engines in. */
const PACKAGE_FILE = "package.json";

/** The part of a package file declaring the engines it runs on. */
const PackageEngines = schema.looseObject({
    /** The engines the package runs on by name, each at a range. */
    engines: PackageJson.shape.engines.exactOptional(),
});

/** The runtimes that load a build's modules by import from the store. */
export const LOADED_RUNTIMES: ReadonlySet<Runtime> = new Set<Runtime>(["workerd", "browser"]);

/** A specifier naming a package by name: no relative or absolute path, and no URL scheme. */
const BARE_SPECIFIER = /^(?![./]|[a-z][a-z0-9+.-]*:)/u;

/** The path of a JavaScript module. */
const MODULE_PATH = /\.m?js$/u;

/** The media type of a JavaScript module, which a runtime loads by import. */
const MODULE_MEDIA_TYPE = "text/javascript";

/** The status of a server unable to answer now, Service Unavailable (RFC 9110 15.6.4). */
const SERVICE_UNAVAILABLE = 503;

/** A build's manifest and files, read through a file transport. */
export class BuildReader {
    /** The manifest's bytes as stored, addressed by the build's digest. */
    readonly bytes: Uint8Array<ArrayBuffer>;
    /** The manifest of the stored package, read from the bytes in the newest format. */
    readonly manifest: BuildManifest;
    /** Stream one package file by its relative path, without keeping it whole in memory. */
    readonly stream: (path: string, signal?: AbortSignal) => Promise<ReadableStream<Uint8Array>>;
    /** The file list, read once. */
    readonly #files = new Once<readonly PackageFile[]>();
    /** The listed files by path, read once. */
    readonly #listed = new Once<ReadonlyMap<string, PackageFile>>();
    /** The manifest's digest, the build's address, taken once. */
    readonly #digest = new Once<Digest>();
    /** The crypto verifying the files' digests. */
    readonly #crypto: Crypto;
    /** The values the reader shares with its owner's other readers. */
    readonly #fileCache: BuildFileCache;
    /** The release's module of its package with its listing, absent for an npm unit's build. */
    readonly #packageModule = new Once<
        { readonly file: PackageFile; readonly bytes: Uint8Array<ArrayBuffer> } | undefined
    >();

    /** Bind a manifest's bytes and its parsed reading to file access. */
    constructor(
        bytes: Uint8Array<ArrayBuffer>,
        stream: BuildReader["stream"],
        crypto: Crypto,
        fileCache: BuildFileCache,
        manifest: BuildManifest = BuildManifest.deserialize(bytes),
    ) {
        // set the manifest bytes and reading, the transport, crypto and values
        this.bytes = bytes;
        this.manifest = manifest;
        this.stream = stream;
        this.#crypto = crypto;
        this.#fileCache = fileCache;
    }

    /** Digest the manifest bytes once: the build's address in every store. */
    digest(): Promise<Digest> {
        return this.#digest.get(() => Digest.of(this.bytes, this.#crypto));
    }

    /** Write a new build over this build's files, its manifest changed. */
    rewrite(
        change: (manifest: BuildManifest) => BuildManifest,
        fileCache: BuildFileCache,
    ): BuildReader {
        return new BuildReader(
            BuildManifest.write(change(this.manifest)),
            this.stream,
            this.#crypto,
            fileCache,
        );
    }

    /** Name every module of the build's outputs on a runtime, below the build's digest. */
    async modules(runtime: Runtime): Promise<ReadonlySet<string>> {
        // name each JavaScript module below the build's output directories on the runtime
        const build = await this.digest();
        const directories = BuildManifest.outputs(this.manifest, runtime).map(
            (output) => `${output.directory}/`,
        );
        const names = (await this.files())
            .filter(
                (file) =>
                    file.mediaType === MODULE_MEDIA_TYPE &&
                    directories.some((directory) => file.path.startsWith(directory)),
            )
            .map((file) => `${build}/${file.path}`);

        return new Set(names);
    }

    /** List the bare specifiers the build's modules on a runtime import by a literal name. */
    async specifiers(runtime: Runtime): Promise<ReadonlySet<string>> {
        // parse each module's imports, keeping the literal ones naming no path or URL
        const specifiers = new Set<string>();
        const build = await this.digest();
        for (const name of await this.modules(runtime)) {
            const code = new TextDecoder().decode(await this.load(name.slice(build.length + 1)));
            const [imports] = await parseImports(code);
            for (const { specifier } of imports) {
                if (typeof specifier === "string" && BARE_SPECIFIER.test(specifier)) {
                    specifiers.add(specifier);
                }
            }
        }

        return specifiers;
    }

    /** Name the modules the build runs by itself: all of an output with workloads or views. */
    async entries(runtime: Runtime): Promise<string[]> {
        // take every module of an output that starts workloads or mounts views, as documents name them by URL
        const build = await this.digest();
        const running = BuildManifest.outputs(this.manifest, runtime)
            .filter(
                (output) =>
                    Object.keys(output.workloads).length > 0 ||
                    Object.keys(output.views).length > 0,
            )
            .map((output) => `${output.directory}/`);
        const modules = await this.modules(runtime);

        return [...modules].filter((name) =>
            running.some((directory) => name.startsWith(`${build}/${directory}`)),
        );
    }

    /** List the files of the build no entry imports: its unused modules and their source maps. */
    async unused(
        files: readonly PackageFile[],
        modules: ReadonlySet<string>,
    ): Promise<Set<Digest>> {
        // take the build's output directories on the runtimes loading modules by import
        const build = await this.digest();
        const directories = Object.values(this.manifest.outputs)
            .filter((output) => LOADED_RUNTIMES.has(output.runtime))
            .map((output) => `${output.directory}/`);

        // leave out each module below them that no root reaches
        const isLeft = (file: PackageFile) => {
            const isModule =
                MODULE_PATH.test(file.path) &&
                directories.some((directory) => file.path.startsWith(directory));

            return isModule && !modules.has(`${build}/${file.path}`);
        };

        // keep bytes a kept file shares, such as a reached module copied for two runtimes
        const kept = new Set(files.filter((file) => !isLeft(file)).map((file) => file.digest));
        const left = files.filter((file) => isLeft(file) && !kept.has(file.digest));

        return new Set(left.map((file) => file.digest));
    }

    /** Read one distributed file whole by its relative path and verify its exact bytes. */
    async load(path: string, signal?: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
        // answer the release's module of its package, which the content leaves out
        const released = path === PackageModule.path ? await this.#released() : undefined;
        if (released !== undefined) {
            return released.bytes;
        }

        // read at most the listed size, refusing a longer body before buffering it
        const file = await this.file(path);
        const bytes = new Uint8Array(file.size);
        let size = 0;
        for await (const chunk of await this.stream(path, signal)) {
            if (size + chunk.byteLength > file.size) {
                throw PackageError.of(
                    "FILE_INVALID",
                    `file '${path}' is invalid: its size does not match`,
                );
            }
            bytes.set(chunk, size);
            size += chunk.byteLength;
        }

        // require the listed size and digest
        await PackageFile.verify(file, bytes.subarray(0, size), this.#crypto);

        return bytes;
    }

    /** Report whether the build distributes a file at a path. */
    async has(path: string): Promise<boolean> {
        // have the release's module of its package
        if (path === PackageModule.path && (await this.#released()) !== undefined) {
            return true;
        }

        const listed = await this.#listed.get(
            async () => new Map((await this.files()).map((file) => [file.path, file])),
        );

        return this.lists().some((file) => file.path === path) || listed.has(path);
    }

    /** Read a distributed file's listing by its path, refusing an unlisted path. */
    async file(path: string): Promise<PackageFile> {
        // list the release's module of its package, which the content leaves out
        const released = path === PackageModule.path ? await this.#released() : undefined;
        if (released !== undefined) {
            return released.file;
        }

        // find the manifest's own references first, as the file list is one of them
        const reference = this.lists().find((file) => file.path === path);
        if (reference !== undefined) {
            return reference;
        }

        // find the path in the file list
        const listed = await this.#listed.get(
            async () => new Map((await this.files()).map((file) => [file.path, file])),
        );
        const file = listed.get(path);
        if (file === undefined) {
            throw PackageError.of("FILE_INVALID", `package file '${path}' is invalid: not listed`);
        }

        return file;
    }

    /** Read the source, executable and asset list. */
    files(): Promise<readonly PackageFile[]> {
        return this.#files.get(() => this.read<PackageFile[]>(this.manifest.lists.files));
    }

    /** Read the files an output's runtime loads, by the output's name. */
    loaded(name: string): Promise<readonly PackageFile[]> {
        const list = present(this.manifest.lists.outputs[name], `the output ${name}`);

        return this.read<PackageFile[]>(list);
    }

    /** Read an output whole, its exports from their list, by the output's name. */
    async output(name: string): Promise<PackageOutput> {
        const output = present(this.manifest.outputs[name], `the output ${name}`);
        const list = present(this.manifest.lists.exports[name], `the exports of output ${name}`);

        return { ...output, exports: await this.read<PackageExports>(list) };
    }

    /** Read the build's outputs on a runtime whole. */
    async outputs(runtime: Runtime): Promise<PackageOutput[]> {
        const names = Object.entries(this.manifest.outputs)
            .filter(([, output]) => output.runtime === runtime)
            .map(([name]) => name);

        return await Promise.all(names.map((name) => this.output(name)));
    }

    /** Read the compiled entries of the build's outputs on a runtime, by exported subpath. */
    async exports(runtime: Runtime): Promise<PackageExports> {
        const exports: PackageExports = {};
        for (const output of await this.outputs(runtime)) {
            for (const [subpath, entry] of Object.entries(output.exports)) {
                if (subpath in exports) {
                    throw PackageError.of(
                        "EXPORT_INVALID",
                        `export '${subpath}' is invalid: two '${runtime}' outputs export it`,
                    );
                }
                exports[subpath] = entry;
            }
        }

        return exports;
    }

    /** List the packages the build imports on a runtime. */
    async dependencies(runtime: Runtime): Promise<string[]> {
        const imported = (await this.outputs(runtime)).flatMap((output) => [
            ...Object.keys(output.peers),
            ...Object.values(output.exports).flatMap((exported) =>
                exported.imports.map((specifier) => DependencyName.of(specifier)),
            ),
        ]);

        return [...new Set(imported)];
    }

    /** List the files runtimes run of the build: the lists and their outputs. */
    async runFiles(runtimes: readonly Runtime[]): Promise<PackageFile[]> {
        // take the lists, then each output on the runtimes
        const names = Object.entries(this.manifest.outputs)
            .filter(([, output]) => runtimes.includes(output.runtime))
            .map(([name]) => name);
        const outputs = await Promise.all(names.map((name) => this.loaded(name)));
        const files = [...this.lists(), ...outputs.flat()];

        return [...new Map(files.map((file) => [file.path, file])).values()];
    }

    /** List what runtimes read of a build beside the bundle linking it: its lists and catalogs. */
    async linkedFiles(runtimes: readonly Runtime[]): Promise<PackageFile[]> {
        // leave out the files below each output's directory
        const files = await this.runFiles(runtimes);
        const directories = Object.values(this.manifest.outputs).map(
            (output) => `${output.directory}/`,
        );

        return files.filter((file) => !directories.some((each) => file.path.startsWith(each)));
    }

    /** List the manifest's own list files: its lists, states and each output's. */
    lists(): PackageFile[] {
        const { files, declarations, relationships, states, outputs, exports } =
            this.manifest.lists;

        return [
            files,
            declarations,
            relationships,
            ...Object.values(states),
            ...Object.values(outputs),
            ...Object.values(exports),
        ];
    }

    /** List every file the build references: its lists and the files they list. */
    async references(): Promise<PackageFile[]> {
        return [...this.lists(), ...(await this.files())];
    }

    /** Read the range of engines the build runs on, `*` for every one. */
    async engine(): Promise<string> {
        // read the range its package file declares
        const file = new TextDecoder().decode(await this.load(PACKAGE_FILE));
        const { engines } = PackageEngines.parse(JSON.parse(file));
        const range = engines?.["destack"];

        // start a declared range at the building engine
        return range === undefined ? "*" : Version.narrow(range, this.manifest.destack);
    }

    /** Read the package's declarations, without the members they derive. */
    async declarations(): Promise<Declaration[]> {
        return (await this.#declared()).filter((declaration) => !Declaration.isMember(declaration));
    }

    /** Read the members the package's declarations derive. */
    async members(): Promise<Declaration[]> {
        return (await this.#declared()).filter((declaration) => Declaration.isMember(declaration));
    }

    /** Read the relationships between the package's declarations and members, as edges. */
    relationships(): Promise<Edge[]> {
        return this.read<Edge[]>(this.manifest.lists.relationships);
    }

    /** Read the declaration list once per release, identifying the package's own declarations. */
    #declared(): Promise<readonly Declaration[]> {
        return this.derive(this.manifest.lists.declarations, "declared", async () => {
            // read the declarations, then set the release's identity on the package's own
            const bytes = await this.load(this.manifest.lists.declarations.path);
            const declarations = schema.array(Declaration).parse(decode(bytes));
            const { manifest } = this;
            if (!BuildManifest.isPackage(manifest)) {
                return declarations;
            }

            // refuse one stamped by another package, which only a build made by hand has
            const { id, name } = manifest.package;
            const foreign = declarations.find(({ description }) => {
                const stamp = description["package"];

                return stamp !== undefined && JsonValue.isObject(stamp) && stamp["id"] !== id;
            });
            if (foreign !== undefined) {
                throw PackageError.of(
                    "DEFINITION_INVALID",
                    `declaration '${foreign.name}' is invalid: another package than '${name}' declares it`,
                );
            }

            return declarations.map((declaration) => ({
                ...declaration,
                description: PackageVersion.identify(
                    declaration.description,
                    manifest.package,
                    PackageVersion.of(manifest.package),
                ),
            }));
        });
    }

    /** Write the release's module of its package and its listing, none for an npm unit's build. */
    #released(): Promise<
        { readonly file: PackageFile; readonly bytes: Uint8Array<ArrayBuffer> } | undefined
    > {
        return this.#packageModule.get(async () => {
            // leave an npm unit's build without one
            const { manifest } = this;
            if (!BuildManifest.isPackage(manifest)) {
                return undefined;
            }

            // list the module's bytes as any file is listed
            const bytes = new TextEncoder().encode(PackageModule.source(manifest.package));
            const digest = await Digest.of(bytes, this.#crypto);
            const file = {
                path: PackageModule.path,
                digest,
                size: bytes.byteLength,
                mediaType: MODULE_TYPE,
            };

            return { file, bytes };
        });
    }

    /** Refuse lists without their formats, as a store checks a build it takes in from outside. */
    async check(): Promise<void> {
        // parse each list against its format
        const { files, declarations, relationships, states, outputs, exports } =
            this.manifest.lists;
        const checked = [
            [files, schema.array(PackageFile)],
            [declarations, schema.array(Declaration)],
            [relationships, schema.array(Edge)],
            ...Object.values(states).map(
                (list) => [list, schema.record(schema.string(), schema.unknown())] as const,
            ),
            ...Object.values(outputs).map((list) => [list, schema.array(PackageFile)] as const),
            ...Object.values(exports).map((list) => [list, PackageExports] as const),
        ] as const;
        for (const [list, format] of checked) {
            const parsed = format.safeParse(await this.read(list));
            if (!parsed.success) {
                throw PackageError.of(
                    "FILE_INVALID",
                    `list '${list.path}' is invalid: does not have its format`,
                );
            }
        }
    }

    /** Derive a value from one of its lists, once per release and name. */
    async derive<Value>(
        file: PackageFile,
        name: string,
        derive: () => Promise<Value>,
    ): Promise<Value> {
        // key it by the release: a Destack package by its identifier, an npm unit by its name
        const { manifest } = this;
        const owner = BuildManifest.isPackage(manifest)
            ? manifest.package.id
            : manifest.package.name;
        const release = `${owner}@${manifest.package.version}`;

        return await this.#fileCache.derive(file, `${release} ${name}`, derive);
    }

    /** Read a listed JSON file, typed by its verified digest as the build wrote it. */
    async read<Value>(file: PackageFile): Promise<Value> {
        return await this.#fileCache.derive(file, "parsed", async () => {
            // freeze it, as every reader shares it
            // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- the verified digest fixes the bytes the build wrote
            return freeze(decode(await this.load(file.path))) as Value;
        });
    }

    /** Write the build, or the files given of it, to a new directory, its manifest last. */
    async writeDirectory(
        directory: string,
        files: FileSystem,
        selected?: readonly PackageFile[],
    ): Promise<void> {
        // require a new directory so a failed write cannot damage an existing build
        await files.mkdir(directory);
        for (const file of selected ?? (await this.references())) {
            const destination = `${directory}/${PackagePath.parse(file.path)}`;
            await files.mkdir(destination.slice(0, destination.lastIndexOf("/")), {
                recursive: true,
            });
            await files.writeFile(destination, await this.load(file.path));
        }

        // write the manifest last, as stored, so the build is readable only once complete
        await files.writeFile(`${directory}/${MANIFEST_PATH}`, this.bytes, { createNew: true });
    }

    /** Open the build a directory keeps, reading the files it lacks from elsewhere when given. */
    static async openDirectory(
        directory: string,
        files: FileSystem,
        crypto: Crypto,
        fileCache: BuildFileCache,
        missing?: BuildReader["stream"],
    ): Promise<BuildReader> {
        // read the manifest, then stream each file it lists from the directory, else from where the caller keeps it
        const bytes = await files.readFile(`${directory}/${MANIFEST_PATH}`);
        const manifest = BuildManifest.parse(decode(bytes));
        const stream: BuildReader["stream"] = async (path, signal) => {
            const file = `${directory}/${PackagePath.parse(path)}`;

            return missing === undefined || (await files.exists(file))
                ? streamFile(file, files, signal)
                : missing(path, signal);
        };

        return new BuildReader(bytes, stream, crypto, fileCache, manifest);
    }

    /** Open an immutable remote package and verify its root manifest. */
    static async open(
        location: PackageLocation,
        fetch: (input: URL, init: RequestInit) => Promise<Response>,
        crypto: Crypto,
        fileCache: BuildFileCache,
        signal?: AbortSignal,
    ): Promise<BuildReader> {
        // restrict relative reads to this package's HTTP endpoint
        location = PackageLocation.parse(location);
        const base = BuildReader.#base(location);

        // authenticate and verify the root before trusting its file references
        const response = await BuildReader.#request(new URL(MANIFEST_PATH, base), fetch, signal);
        const bytes = new Uint8Array(await response.arrayBuffer());
        await PackageFile.verify(
            {
                path: MANIFEST_PATH,
                digest: location.manifest,
                size: bytes.byteLength,
                mediaType: "application/json",
            },
            bytes,
            crypto,
        );
        const manifest = BuildManifest.parse(decode(bytes));

        return new BuildReader(
            bytes,
            async (path, read) => {
                const encoded = PackagePath.parse(path)
                    .split("/")
                    .map(encodeURIComponent)
                    .join("/");
                const file = await BuildReader.#request(
                    new URL(`files/${encoded}`, base),
                    fetch,
                    read ?? signal,
                );

                return present(file.body, "a package file's body");
            },
            crypto,
            fileCache,
            manifest,
        );
    }

    /** Open a build at its digest path on an origin, and verify its manifest. */
    static async origin(
        base: URL,
        digest: Digest,
        fetch: (input: URL, init: RequestInit) => Promise<Response>,
        crypto: Crypto,
        fileCache: BuildFileCache,
    ): Promise<BuildReader> {
        // read and verify the manifest
        const root = new URL(`${digest}/`, base);
        const response = await BuildReader.#request(new URL(MANIFEST_PATH, root), fetch, undefined);
        const bytes = new Uint8Array(await response.arrayBuffer());
        await PackageFile.verify(
            { path: MANIFEST_PATH, digest, size: bytes.byteLength, mediaType: "application/json" },
            bytes,
            crypto,
        );

        // read each file at its path below the build
        return new BuildReader(
            bytes,
            async (path, signal) => {
                const encoded = PackagePath.parse(path)
                    .split("/")
                    .map(encodeURIComponent)
                    .join("/");
                const file = await BuildReader.#request(new URL(encoded, root), fetch, signal);

                return present(file.body, "a package file's body");
            },
            crypto,
            fileCache,
        );
    }

    /** Read a remote package's endpoint, refusing anything but a plain HTTP URL. */
    static #base(location: PackageLocation): URL {
        // refuse credentials, queries, fragments and other schemes, and end the path with a slash
        const base = new URL(location.url);
        if (
            !["https:", "http:"].includes(base.protocol) ||
            base.username ||
            base.password ||
            base.search ||
            base.hash
        ) {
            throw PackageError.of(
                "FILE_INVALID",
                "package URL is invalid: must be HTTP without credentials, query or fragment",
            );
        }
        if (!base.pathname.endsWith("/")) {
            base.pathname += "/";
        }

        return base;
    }

    /** Request one package file, rejecting HTTP failures before its body is read. */
    static async #request(
        url: URL,
        fetch: (input: URL, init: RequestInit) => Promise<Response>,
        signal: AbortSignal | undefined,
    ): Promise<Response> {
        const response = await fetch(url, {
            redirect: "manual",
            ...(signal === undefined ? {} : { signal }),
        });
        if (!response.ok) {
            await response.body?.cancel();
            const address = `${url.origin}${url.pathname}`;
            const reason =
                response.status === SERVICE_UNAVAILABLE ? "FILE_UNAVAILABLE" : "FILE_INVALID";
            throw PackageError.of(
                reason,
                `package read failed: HTTP ${response.status} at ${address}`,
            );
        }

        return response;
    }
}

/** A file opened for streaming: its handle and the reader of its bytes. */
interface OpenedFile {
    /** The open file. */
    readonly handle: FileHandle;
    /** The reader of its bytes. */
    readonly reader: ReturnType<typeof readerOf>;
}

/** Read an open file's bytes as its stream's reader. */
function readerOf(handle: FileHandle) {
    return handle.readable().getReader();
}

/** Stream a file, opening it on the first read, so an unread stream holds no handle. */
async function streamFile(
    file: string,
    files: FileSystem,
    signal: AbortSignal | undefined,
): Promise<ReadableStream<Uint8Array>> {
    // open the file at the first read, closing it once whichever of its end, a failure, a cancel or the abort comes first
    signal?.throwIfAborted();
    let opened: Promise<OpenedFile> | undefined;
    let closing: Promise<void> | undefined;
    const open = (): Promise<OpenedFile> => {
        opened ??= files
            .open(file, { read: true })
            .then((handle): OpenedFile => ({ handle, reader: readerOf(handle) }));

        return opened;
    };
    const close = () =>
        (closing ??=
            opened === undefined ? Promise.resolve() : opened.then(({ handle }) => handle.close()));
    signal?.addEventListener("abort", () => void close(), { once: true });

    return new ReadableStream<Uint8Array>({
        pull: async (controller) => {
            try {
                // pass the next chunk on, refusing a read after the abort
                signal?.throwIfAborted();
                const next = await (await open()).reader.read();

                // close the file at its end
                if (next.done) {
                    await close();
                    controller.close();
                }
                // pass a chunk on
                else {
                    controller.enqueue(next.value);
                }
            } catch (error) {
                await close();
                throw error;
            }
        },
        cancel: async () => {
            // cancel an opened read, then close the file
            if (opened !== undefined) {
                await (await opened).reader.cancel();
            }
            await close();
        },
    });
}

/** Decode a JSON file's verified bytes. */
function decode(bytes: Uint8Array<ArrayBuffer>): unknown {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
}

/** Freeze a parsed root value, as readers share it under readonly types. */
function freeze<Value>(value: Value): Value {
    // freeze the shared root without walking every nested schema node
    if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
        Object.freeze(value);
    }

    return value;
}
