import { type Crypto, type FileHandle, type FileSystem, Once } from "@destack/environment";
import { Digest, type JsonObject, JsonValue, present, schema } from "@destack/schema";
import { PackageFile, PackagePath } from "../file/file.ts";
import { SourceMapReference } from "../source/map.ts";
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
import { DependencyName } from "../definition/index.ts";

/** The path of a build's root manifest beside its files, in stores and running workloads. */
export const MANIFEST_PATH = "manifest.json";

/** The runtimes that load a build's modules by import from the store. */
export const LOADED_RUNTIMES: ReadonlySet<Runtime> = new Set<Runtime>(["workerd", "browser"]);

/** A specifier naming a package by name: no relative or absolute path, and no URL scheme. */
const BARE_SPECIFIER = /^(?![./]|[a-z][a-z0-9+.-]*:)/u;

/** The suffix of a module's source map beside it. */
export const MAP_SUFFIX = ".map";

/** The path of a JavaScript module. */
const MODULE_PATH = /\.m?js$/u;

/** The media type of a JavaScript module, which a runtime loads by import. */
const MODULE_MEDIA_TYPE = "text/javascript";

/** The status of a server unable to answer now, Service Unavailable (RFC 9110 15.6.4). */
const SERVICE_UNAVAILABLE = 503;

/** The most source bytes of parsed lists a cache keeps: 8 MiB, about 25 MB once parsed. */
const KEPT_LIST_BYTES = 8 * 1024 * 1024;

/** The parsed lists of builds by their file's digest, kept within a byte budget. */
export class BuildListCache {
    /** Each kept list's parse and source bytes, the least recently read first. */
    readonly #lists = new Map<
        Digest,
        { readonly value: Promise<unknown>; readonly bytes: number }
    >();
    /** The source bytes of the kept lists. */
    #bytes = 0;
    /** The values derived from each kept list, by its digest, then by release and deriver. */
    readonly #derived = new Map<Digest, Map<string, WeakMap<object, Promise<unknown>>>>();

    /** Read a list's value, parsing it once per digest while kept. */
    read(file: PackageFile, parse: () => Promise<unknown>): Promise<unknown> {
        // take a kept list, marking it the most recently read
        const kept = this.#lists.get(file.digest);
        if (kept !== undefined) {
            this.#lists.delete(file.digest);
            this.#lists.set(file.digest, kept);

            return kept.value;
        }

        // parse it once, frozen as every reader shares it, forgetting a failed parse
        const value = parse().then(freeze);
        this.#lists.set(file.digest, { value, bytes: file.size });
        this.#bytes += file.size;
        value.catch(() => this.#forget(file.digest));

        // forget the least recently read lists past the budget, keeping this one
        for (const digest of this.#lists.keys()) {
            if (this.#bytes <= KEPT_LIST_BYTES || digest === file.digest) {
                break;
            }
            this.#forget(digest);
        }

        return value;
    }

    /** Derive a value from a list once per release and deriver, kept while the list is. */
    derive(
        file: PackageFile,
        release: string,
        deriver: object,
        derive: () => Promise<unknown>,
    ): Promise<unknown> {
        // take the value this deriver derived for the release
        const byRelease =
            this.#derived.get(file.digest) ?? new Map<string, WeakMap<object, Promise<unknown>>>();
        this.#derived.set(file.digest, byRelease);
        const byDeriver = byRelease.get(release) ?? new WeakMap<object, Promise<unknown>>();
        byRelease.set(release, byDeriver);
        const kept = byDeriver.get(deriver);
        if (kept !== undefined) {
            return kept;
        }

        // derive it once, forgetting a failed one
        const value = derive();
        byDeriver.set(deriver, value);
        value.catch(() => byDeriver.delete(deriver));

        return value;
    }

    /** Forget a kept list and the values derived from it. */
    #forget(digest: Digest): void {
        const kept = this.#lists.get(digest);
        if (kept !== undefined) {
            this.#lists.delete(digest);
            this.#bytes -= kept.bytes;
        }
        this.#derived.delete(digest);
    }
}

/** Deriver token for parsed declarations in `BuildListCache`. */
const DECLARED_DERIVER = {};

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
    /** The source map list, read once. */
    readonly #sourceMaps = new Once<readonly SourceMapReference[]>();
    /** The listed files by path, read once. */
    readonly #listed = new Once<ReadonlyMap<string, PackageFile>>();
    /** The manifest's digest, the build's address, taken once. */
    readonly #digest = new Once<Digest>();
    /** The crypto verifying the files' digests. */
    readonly #crypto: Crypto;
    /** The parsed lists the reader shares with its owner's other readers. */
    readonly #lists: BuildListCache;
    /** The release's module of its package with its listing, absent for an npm unit's build. */
    readonly #packageModule = new Once<
        { readonly file: PackageFile; readonly bytes: Uint8Array<ArrayBuffer> } | undefined
    >();

    /** Bind a manifest's bytes and its parsed reading to file access. */
    constructor(
        bytes: Uint8Array<ArrayBuffer>,
        stream: BuildReader["stream"],
        crypto: Crypto,
        lists: BuildListCache,
        manifest: BuildManifest = BuildManifest.deserialize(bytes),
    ) {
        // set the manifest bytes and reading, the transport, crypto and parsed lists
        this.bytes = bytes;
        this.manifest = manifest;
        this.stream = stream;
        this.#crypto = crypto;
        this.#lists = lists;
    }

    /** Digest the manifest bytes once: the build's address in every store. */
    digest(): Promise<Digest> {
        return this.#digest.get(() => Digest.of(this.bytes, this.#crypto));
    }

    /** Write a new build over this build's files, its manifest changed. */
    rewrite(
        change: (manifest: BuildManifest) => BuildManifest,
        lists: BuildListCache,
    ): BuildReader {
        return new BuildReader(
            BuildManifest.write(change(this.manifest)),
            this.stream,
            this.#crypto,
            lists,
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

        // leave out each module below them that no root reaches, with the source map beside it
        const isLeft = (file: PackageFile) => {
            const module = file.path.endsWith(MAP_SUFFIX)
                ? file.path.slice(0, -MAP_SUFFIX.length)
                : file.path;
            const isModule =
                MODULE_PATH.test(module) &&
                directories.some((directory) => module.startsWith(directory));

            return isModule && !modules.has(`${build}/${module}`);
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

    /** Read the source maps of an output's files, which symbolicate what its runtime loads. */
    async maps(name: string): Promise<readonly PackageFile[]> {
        const { directory } = present(this.manifest.outputs[name], `the output ${name}`);

        return (await this.files()).filter(
            (file) => file.path.startsWith(`${directory}/`) && file.path.endsWith(".map"),
        );
    }

    /** List the files runtimes run of the build: the lists and their outputs, without maps. */
    async runFiles(runtimes: readonly Runtime[]): Promise<PackageFile[]> {
        // take the lists, then each output on the runtimes
        const names = Object.entries(this.manifest.outputs)
            .filter(([, output]) => runtimes.includes(output.runtime))
            .map(([name]) => name);
        const outputs = await Promise.all(names.map((name) => this.loaded(name)));
        const files = [...this.lists(), ...outputs.flat()];

        return [...new Map(files.map((file) => [file.path, file])).values()];
    }

    /** Read generated-file and source-map associations. */
    sourceMaps(): Promise<readonly SourceMapReference[]> {
        return this.#sourceMaps.get(() =>
            this.read<SourceMapReference[]>(this.manifest.lists.sourceMaps),
        );
    }

    /** List the manifest's own list files: its lists, states and each output's. */
    lists(): PackageFile[] {
        const { files, sourceMaps, declarations, relationships, states, outputs, exports } =
            this.manifest.lists;

        return [
            files,
            sourceMaps,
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

    /** Read a static resource state by name, at the release's version, absent when none. */
    async state(name: string): Promise<JsonObject | undefined> {
        // read the listed state file and attach the release's package identity
        const listed = this.manifest.lists.states[name];
        if (listed === undefined) {
            return undefined;
        }
        const state = JsonValue.object(await this.read<JsonValue>(listed));
        const { manifest } = this;

        return BuildManifest.isPackage(manifest)
            ? BuildManifest.identifyState(
                  name,
                  state,
                  manifest.package,
                  PackageVersion.of(manifest.package),
              )
            : state;
    }

    /** Read the declaration list once per release, identifying the package's own declarations. */
    #declared(): Promise<readonly Declaration[]> {
        return this.derive(this.manifest.lists.declarations, DECLARED_DERIVER, async () => {
            // read the declarations, then set the release's identity on the package's own
            const read = await this.read<JsonValue>(this.manifest.lists.declarations);
            const declarations = schema.array(Declaration).parse(read);
            const { manifest } = this;

            return BuildManifest.isPackage(manifest)
                ? declarations.map((declaration) => ({
                      ...declaration,
                      description: PackageVersion.identify(
                          declaration.description,
                          manifest.package,
                          PackageVersion.of(manifest.package),
                      ),
                  }))
                : declarations;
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
        const { files, sourceMaps, declarations, relationships, states, outputs, exports } =
            this.manifest.lists;
        const checked = [
            [files, schema.array(PackageFile)],
            [sourceMaps, schema.array(SourceMapReference)],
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

    /** Derive a value from one of its lists, once per release and deriver on the machine. */
    async derive<Value>(
        file: PackageFile,
        deriver: object,
        derive: () => Promise<Value>,
    ): Promise<Value> {
        // key it by the release: a Destack package by its identifier, an npm unit by its name
        const { manifest } = this;
        const owner = BuildManifest.isPackage(manifest)
            ? manifest.package.id
            : manifest.package.name;
        const release = `${owner}@${manifest.package.version}`;
        const derived = await this.#lists.derive(file, release, deriver, derive);

        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- the deriver keeps one value type under its release
        return derived as Value;
    }

    /** Read a listed JSON file, typed by its verified digest as the build wrote it. */
    async read<Value>(file: PackageFile): Promise<Value> {
        const parsed = await this.#lists.read(file, async () => decode(await this.load(file.path)));

        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- the verified digest fixes the bytes the build wrote
        return parsed as Value;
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
        lists: BuildListCache,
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

        return new BuildReader(bytes, stream, crypto, lists, manifest);
    }

    /** Open an immutable remote package and verify its root manifest. */
    static async open(
        location: PackageLocation,
        fetch: (input: URL, init: RequestInit) => Promise<Response>,
        crypto: Crypto,
        lists: BuildListCache,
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
            lists,
            manifest,
        );
    }

    /** Open a build at its digest path on an origin, and verify its manifest. */
    static async origin(
        base: URL,
        digest: Digest,
        fetch: (input: URL, init: RequestInit) => Promise<Response>,
        crypto: Crypto,
        lists: BuildListCache,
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
            lists,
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
