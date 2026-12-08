import { MediaType, PackageFile } from "@destack/package/file";
import { BuildManifest, parseImports } from "@destack/package/manifest";
import { canonicalize, Digest, type DigestCrypto, present, schema } from "@destack/schema";
import { BuildError } from "../error/index.ts";
import { BuildObject } from "../store/object.ts";
import type { BuildStore } from "../store/store.ts";

/** The file name of a chunk or its source map. */
const CHUNK_FILE = /^(?<digest>[0-9a-f]{64})\.js(?<map>\.map)?$/u;

/** The bundle format, bumped when linking or Rolldown changes. */
export const BUNDLE_FORMAT = 8;

/** The runtimes whose code links into bundles. */
export const BUNDLE_RUNTIMES = ["browser", "workerd"] as const;

/** The name of a whole-module import. */
export const WHOLE_MODULE = "*";

/** The directory of attached bundles. */
const BUNDLES_DIRECTORY = "bundle/";

/** The directory of this format's attached bundles. */
const BUNDLE_DIRECTORY = `${BUNDLES_DIRECTORY}${String(BUNDLE_FORMAT)}/`;

/** The form's file name in a bundle directory. */
const FORM_FILE = "bundle.json";

/** The base URL of chunk imports. */
const CHUNK_BASE = "file:///";

/** The path of an attached bundle's form. */
const ATTACHED_FORM = new RegExp(`^${BUNDLE_DIRECTORY}[0-9a-f]{64}/bundle\\.json$`, "u");

/** The placeholder for an own-chunk import while digesting. */
const CHUNK_PLACEHOLDER = '"\0chunk"';

/** The URL of a file beside a chunk, as Rolldown writes an emitted file's. */
const FILE_URL = /new URL\((?<quote>["'`])(?<path>[^"'`\\]+)\k<quote>,\s*import\.meta\.url\)/gu;

/** The source map comment Rolldown ends a chunk with. */
const SOURCE_MAP_COMMENT = /\n?\/\/# sourceMappingURL=[^\n]*\n?$/u;

/** A bundle's export or import. */
const entry = schema.object({
    /** The entry chunk's digest. */
    chunk: Digest,
    /** The names. */
    names: schema.array(schema.string()),
});

/** A bundle's stored form. */
const form = schema.object({
    /** The runtime of its code. */
    runtime: schema.enum(BUNDLE_RUNTIMES),
    /** The images it links. */
    images: schema.array(Digest).min(1),
    /** The bundles below. */
    below: schema.array(Digest),
    /** The blobs of each chunk's code and source map. */
    chunks: schema.record(Digest, schema.object({ code: Digest, map: Digest.nullable() })),
    /** The exports. */
    exports: schema.record(
        schema.string(),
        entry.extend({ stylesheets: schema.array(schema.string()) }),
    ),
    /** Each import of a specifier below. */
    imports: schema.record(schema.string(), entry),
    /** The blob of each asset, by path. */
    assets: schema.record(schema.string(), Digest),
});

/** A bundle's stored form. */
type BundleForm = schema.Infer<typeof form>;

/** A runtime whose code links into bundles. */
export type BundleRuntime = (typeof BUNDLE_RUNTIMES)[number];

/** The fields of a bundle its digest covers. */
type BundleField = "runtime" | "images" | "below" | "chunks" | "exports" | "imports" | "assets";

/** The linked code of some images for one runtime. */
export class Bundle {
    /** The digest of the stored form. */
    readonly digest: Digest;
    /** The runtime of its code. */
    readonly runtime: BundleRuntime;
    /** The images it links. */
    readonly images: readonly Digest[];
    /** The bundles its imports resolve to. */
    readonly below: readonly Digest[];
    /** The chunks by digest. */
    readonly chunks: ReadonlyMap<
        Digest,
        { readonly code: BundleBlob; readonly map: BundleBlob | undefined }
    >;
    /** The exports by key. */
    readonly exports: ReadonlyMap<
        string,
        {
            readonly chunk: Digest;
            readonly names: readonly string[];
            readonly stylesheets: readonly string[];
        }
    >;
    /** The imports from lower bundles. */
    readonly imports: ReadonlyMap<
        string,
        { readonly chunk: Digest; readonly names: readonly string[] }
    >;
    /** The assets by path. */
    readonly assets: ReadonlyMap<string, BundleBlob>;

    /** Keep a bundle's digest and fields. */
    private constructor(digest: Digest, fields: Pick<Bundle, BundleField>) {
        // keep the fields
        this.digest = digest;
        this.runtime = fields.runtime;
        this.images = fields.images;
        this.below = fields.below;
        this.chunks = fields.chunks;
        this.exports = fields.exports;
        this.imports = fields.imports;
        this.assets = fields.assets;
    }

    /** Make a bundle of its fields. */
    static async of(fields: Pick<Bundle, BundleField>, crypto: DigestCrypto): Promise<Bundle> {
        const digest = await Digest.json(Bundle.#form(fields), crypto);

        return new Bundle(digest, fields);
    }

    /** Read a bundle's attachment directory. */
    static async directory(
        fields: Pick<Bundle, "runtime" | "images" | "below">,
        crypto: DigestCrypto,
    ): Promise<string> {
        const { runtime, images, below } = fields;
        const digest = await Digest.json({ format: BUNDLE_FORMAT, runtime, images, below }, crypto);

        return `${BUNDLE_DIRECTORY}${digest}/`;
    }

    /** Report whether an image is an app with code for a runtime. */
    static isApp(root: BuildManifest, runtime: BundleRuntime): boolean {
        return root.role === "app" && BuildManifest.outputs(root, runtime).length > 0;
    }

    /** Report whether an attachment path lies in a bundle. */
    static isPath(path: string): boolean {
        return path.startsWith(BUNDLES_DIRECTORY);
    }

    /** Report whether an attachment path lies in a bundle of another format. */
    static isOutdated(path: string): boolean {
        return Bundle.isPath(path) && !path.startsWith(BUNDLE_DIRECTORY);
    }

    /** Report whether an image belongs to the platform bundle: every builtin and library. */
    static isPlatform(root: BuildManifest): boolean {
        return root.role !== "app";
    }

    /** Count the bytes of some code in UTF-8. */
    static bytes(code: Iterable<string>): number {
        const encoder = new TextEncoder();

        return [...code].reduce((total, each) => total + encoder.encode(each).byteLength, 0);
    }

    /** Read the specifier of a package's export. */
    static specifier(name: string, subpath: string): string {
        return subpath === "." ? name : `${name}${subpath.slice(1)}`;
    }

    /** Read the export key of a package file. */
    static path(name: string, path: string): string {
        return `${name}/${path}`;
    }

    /** Find the bundle of some images for a runtime. */
    static async find(
        fields: Pick<Bundle, "runtime" | "images" | "below">,
        store: BuildStore,
    ): Promise<Bundle | undefined> {
        // read the first image's bundle
        const { runtime, images, below } = fields;
        const directory = await Bundle.directory(fields, store.environment.crypto);
        const [first] = images;
        const attached = await store.attachment(
            present(first, "an image"),
            `${directory}${FORM_FILE}`,
        );
        if (attached !== undefined) {
            return await Bundle.read(attached.digest, store);
        }

        // else take the layer's
        const shipped = (await store.shipped()).find(
            (each) =>
                each.runtime === runtime &&
                each.images.join() === images.join() &&
                each.below.join() === below.join(),
        );

        return shipped === undefined ? undefined : await Bundle.read(shipped.digest, store);
    }

    /** Read the bundle a link key caches, bound to some images, absent on a miss. */
    static async cached(
        key: Digest,
        images: readonly Digest[],
        store: BuildStore,
    ): Promise<Bundle | undefined> {
        // read the cached form
        const stored = await store.cache.get(key);
        if (stored === undefined) {
            return undefined;
        } else if (stored.kind !== "bundle") {
            throw BuildError.of(
                "LINK_INVALID",
                `link key '${key}' is invalid: it caches a ${stored.kind}, not a bundle`,
            );
        }

        // bind its content to the images
        const { runtime, below, chunks, exports, imports, assets } = await Bundle.read(
            stored.form,
            store,
        );

        return await Bundle.of(
            { runtime, images, below, chunks, exports, imports, assets },
            store.environment.crypto,
        );
    }

    /** List an image's bundles. */
    static async attached(image: Digest, store: BuildStore): Promise<Bundle[]> {
        const files = await store.attachments(image);
        const forms = files.filter((file) => ATTACHED_FORM.test(file.path));

        return await Promise.all(forms.map((file) => Bundle.read(file.digest, store)));
    }

    /** List the bundles a store's layer ships, each with what it links. */
    static shipped(
        store: BuildStore,
    ): Promise<Pick<Bundle, "digest" | "runtime" | "images" | "below">[]> {
        return Promise.all(
            store.layer.bundles.map(async (digest) => {
                const { runtime, images, below } = await Bundle.#stored(digest, store);

                return { digest, runtime, images, below };
            }),
        );
    }

    /** Read the platform's bundle for a runtime. */
    static async platform(runtime: BundleRuntime, store: BuildStore): Promise<Bundle> {
        // find the layer's base bundle
        const platforms = (await store.shipped()).filter(
            (each) => each.runtime === runtime && each.below.length === 0,
        );
        const [platform] = platforms;
        if (platform === undefined || platforms.length > 1) {
            throw BuildError.of(
                "LINK_INVALID",
                `layer is invalid: it ships '${String(platforms.length)}' platform bundles for '${runtime}', not one`,
            );
        }

        return await Bundle.read(platform.digest, store);
    }

    /** Read a stored bundle by its digest. */
    static async read(digest: Digest, store: BuildStore): Promise<Bundle> {
        // read the form, leaving each blob to its first use
        const stored = await Bundle.#stored(digest, store);
        const blob = (each: Digest) => BundleBlob.stored(each, store);
        const chunks = new Map(
            Object.entries(stored.chunks).map(([chunk, blobs]) => [
                Digest.parse(chunk),
                {
                    code: blob(blobs.code),
                    map: blobs.map === null ? undefined : blob(blobs.map),
                },
            ]),
        );
        const assets = new Map(
            Object.entries(stored.assets).map(([path, each]) => [path, blob(each)]),
        );

        // build the bundle under its stored digest
        return new Bundle(digest, {
            runtime: stored.runtime,
            images: stored.images,
            below: stored.below,
            chunks,
            exports: new Map(Object.entries(stored.exports)),
            imports: new Map(Object.entries(stored.imports)),
            assets,
        });
    }

    /** Find a file's blob by path: an asset, a chunk or its map. */
    blob(path: string): BundleBlob | undefined {
        // find an asset by its path
        const named = CHUNK_FILE.exec(path)?.groups;
        if (named === undefined) {
            return this.assets.get(path);
        }

        // find a chunk or its map
        const chunk = this.chunks.get(Digest.parse(named["digest"]));

        return named["map"] === undefined ? chunk?.code : chunk?.map;
    }

    /** Read a page's head. */
    async head(
        key: string,
        below: readonly Bundle[],
    ): Promise<{
        readonly script: Digest;
        readonly preloads: readonly Digest[];
        readonly stylesheets: readonly string[];
    }> {
        // refuse other lower bundles
        const digests = below.map((bundle) => bundle.digest);
        if (digests.join() !== this.below.join()) {
            throw BuildError.of(
                "LINK_INVALID",
                `head of '${this.digest}' is invalid: bundled over '${this.below.join("', '")}', not '${digests.join("', '")}'`,
            );
        }
        const exported = present(this.exports.get(key), `export '${key}' of '${this.digest}'`);
        const reached = await this.#reach(exported.chunk, below, "static");

        return {
            script: exported.chunk,
            preloads: [...reached.keys()].filter((digest) => digest !== exported.chunk),
            stylesheets: exported.stylesheets,
        };
    }

    /** Read an export's chunks by file name. */
    async modules(key: string, below: readonly Bundle[]): Promise<Map<string, string>> {
        const exported = present(this.exports.get(key), `export '${key}' of '${this.digest}'`);
        const reached = await this.#reach(exported.chunk, below, "all");

        return new Map([...reached].map(([digest, code]) => [`${digest}.js`, code]));
    }

    /** Read a chunk and the chunks it imports. */
    async #reach(
        chunk: Digest,
        below: readonly Bundle[],
        imports: "static" | "all",
    ): Promise<Map<Digest, string>> {
        // read a chunk's code in this bundle or one below
        const bundles = [this, ...below];
        const code = (digest: Digest) =>
            present(
                bundles
                    .map((bundle) => bundle.chunks.get(digest))
                    .find((each) => each !== undefined),
                `chunk '${digest}'`,
            ).code.text();

        // follow the imports once per chunk
        const reached = new Map([[chunk, await code(chunk)]]);
        for (const [, text] of reached) {
            const [parsed] = await parseImports(text);
            for (const { specifier, type } of parsed) {
                const isTaken = imports === "all" || type === "static" || type === "reexport-star";
                const target = typeof specifier === "string" ? chunkOf(specifier) : undefined;
                if (isTaken && target !== undefined && !reached.has(target)) {
                    reached.set(target, await code(target));
                }
            }
        }

        return reached;
    }

    /** Link the chunks over other lower bundles. */
    async relink(below: readonly Bundle[], crypto: DigestCrypto): Promise<Bundle> {
        // map old chunks to new
        const exported = Bundle.exported(below);
        const moved = new Map<Digest, Digest>();
        const imports = new Map<
            string,
            { readonly chunk: Digest; readonly names: readonly string[] }
        >();
        for (const [specifier, imported] of this.imports) {
            const target = Bundle.resolve(exported, specifier, imported.names, this.digest);
            const previous = moved.get(imported.chunk);
            if (previous !== undefined && previous !== target.chunk) {
                throw BuildError.of(
                    "LINK_INVALID",
                    `rebundle of '${this.digest}' is invalid: chunk '${imported.chunk}' splits into '${previous}' and '${target.chunk}'`,
                );
            }
            moved.set(imported.chunk, target.chunk);
            imports.set(specifier, { chunk: target.chunk, names: imported.names });
        }

        // digest the chunks again
        const files = await Promise.all(
            [...this.chunks].map(async ([digest, chunk]) => ({
                fileName: `${digest}.js`,
                code: await chunk.code.text(),
                map: await chunk.map?.text(),
            })),
        );
        const digested = await Bundle.address(
            files,
            (specifier) => {
                const chunk = chunkOf(specifier);

                return chunk === undefined ? undefined : moved.get(chunk);
            },
            crypto,
        );
        const renamed = (digest: Digest) =>
            present(digested.get(`${digest}.js`), `chunk '${digest}'`).digest;
        const exports = new Map(
            [...this.exports].map(([key, each]) => [key, { ...each, chunk: renamed(each.chunk) }]),
        );

        return await Bundle.of(
            {
                runtime: this.runtime,
                images: this.images,
                below: below.map((each) => each.digest),
                chunks: await Bundle.chunked(digested, crypto),
                exports,
                imports,
                assets: this.assets,
            },
            crypto,
        );
    }

    /** Cache the bundle under a link key, retaining its files, which are stored already. */
    async cache(key: Digest, store: BuildStore): Promise<void> {
        const chunks = [...this.chunks.values()].flatMap(({ code, map }) =>
            map === undefined ? [code] : [code, map],
        );
        await store.cache.set(key, {
            kind: "bundle",
            form: this.digest,
            blobs: [...chunks, ...this.assets.values()].map((each) => each.digest),
        });
    }

    /** Store the files and attach them to an image, the first of its own unless given. */
    async attach(
        store: BuildStore,
        subject: Digest = present(this.images[0], "an image"),
    ): Promise<void> {
        // store each file once
        const { crypto } = store.environment;
        const files = await this.files(crypto);
        const blobs = new Map(
            files.map(({ file, bytes }) => [file.digest, { digest: file.digest, bytes }]),
        );
        await store.write(BuildObject.files([...blobs.values()]));

        // attach them to the image
        const directory = await Bundle.directory(this, crypto);
        const attached = files.map(({ file }) => ({ ...file, path: `${directory}${file.path}` }));
        await store.attach(subject, attached);
    }

    /** Describe the files with their bytes. */
    async files(
        crypto: DigestCrypto,
    ): Promise<{ readonly file: PackageFile; readonly bytes: Uint8Array<ArrayBuffer> }[]> {
        // read each chunk, its map and each asset
        const chunks = [...this.chunks].flatMap(([digest, chunk]) => [
            { path: `${digest}.js`, blob: chunk.code },
            ...(chunk.map === undefined ? [] : [{ path: `${digest}.js.map`, blob: chunk.map }]),
        ]);
        const listed = [...chunks, ...[...this.assets].map(([path, blob]) => ({ path, blob }))];

        return [
            await this.#formFile(crypto),
            ...(await Promise.all(
                listed.map(async ({ path, blob }) => {
                    const bytes = await blob.bytes();
                    const size = bytes.byteLength;

                    return {
                        file: { path, digest: blob.digest, size, mediaType: MediaType.of(path) },
                        bytes,
                    };
                }),
            )),
        ];
    }

    /** Describe the form's file with its bytes. */
    async #formFile(
        crypto: DigestCrypto,
    ): Promise<{ readonly file: PackageFile; readonly bytes: Uint8Array<ArrayBuffer> }> {
        const bytes = new TextEncoder().encode(canonicalize(Bundle.#form(this)));
        const file = await PackageFile.describe(FORM_FILE, MediaType.of(FORM_FILE), bytes, crypto);

        return { file, bytes };
    }

    /** Key digested chunks by their digests. */
    static async chunked(
        digested: ReadonlyMap<string, DigestedChunk>,
        crypto: DigestCrypto,
    ): Promise<Bundle["chunks"]> {
        const text = (value: string) => BundleBlob.of(new TextEncoder().encode(value), crypto);

        return new Map(
            await Promise.all(
                [...digested.values()].map(
                    async (chunk) =>
                        [
                            chunk.digest,
                            {
                                code: await text(chunk.code),
                                map: chunk.map === undefined ? undefined : await text(chunk.map),
                            },
                        ] as const,
                ),
            ),
        );
    }

    /** Collect the lower bundles' exports. */
    static exported(
        below: readonly Bundle[],
    ): Map<string, { readonly chunk: Digest; readonly names: readonly string[] }> {
        const exported = new Map<
            string,
            { readonly chunk: Digest; readonly names: readonly string[] }
        >();
        for (const bundle of below) {
            for (const [specifier, each] of bundle.exports) {
                if (exported.has(specifier)) {
                    throw BuildError.of(
                        "LINK_INVALID",
                        `import '${specifier}' is invalid: two bundles below export it`,
                    );
                }
                exported.set(specifier, each);
            }
        }

        return exported;
    }

    /** Resolve an import against the lower exports. */
    static resolve(
        exported: ReadonlyMap<
            string,
            { readonly chunk: Digest; readonly names: readonly string[] }
        >,
        specifier: string,
        names: readonly string[],
        importer: string,
    ): { readonly chunk: Digest; readonly names: readonly string[] } {
        // refuse a missing specifier
        const target = exported.get(specifier);
        if (target === undefined) {
            throw BuildError.of(
                "LINK_INVALID",
                `bundle of '${importer}' is invalid: the bundles below do not export '${specifier}'`,
            );
        }

        // refuse a missing name
        const missing = names.filter(
            (name) => name !== WHOLE_MODULE && !target.names.includes(name),
        );
        if (missing.length > 0) {
            throw BuildError.of(
                "LINK_INVALID",
                `bundle of '${importer}' is invalid: '${specifier}' does not export '${missing.join("', '")}'`,
            );
        }

        return target;
    }

    /** Digest chunks and rewrite their imports. */
    static async address(
        files: readonly {
            readonly fileName: string;
            readonly code: string;
            readonly map: string | undefined;
        }[],
        resolve: (specifier: string) => Digest | undefined,
        crypto: DigestCrypto,
    ): Promise<Map<string, DigestedChunk>> {
        // read each chunk's imports
        const own = new Set(files.map((file) => file.fileName));
        const read = await Promise.all(
            files.map(async (file) => {
                // split own and lower imports
                const code = file.code.replace(SOURCE_MAP_COMMENT, "\n");
                const [parsed] = await parseImports(code);
                const spans: Span[] = [];
                for (const imported of parsed) {
                    const { specifier } = imported;
                    if (typeof specifier !== "string") {
                        continue;
                    }
                    const isQuoted = /["'`]/u.test(code[imported.start] ?? "");
                    const path = specifier.startsWith(".")
                        ? join(file.fileName, specifier)
                        : undefined;
                    const target =
                        path !== undefined && own.has(path)
                            ? { path }
                            : (() => {
                                  const digest = resolve(specifier);

                                  return digest === undefined ? undefined : { digest };
                              })();
                    if (target !== undefined) {
                        spans.push({ start: imported.start, end: imported.end, isQuoted, target });
                    }
                }

                // find the own chunks its URLs load
                for (const loaded of code.matchAll(FILE_URL)) {
                    const literal = present(loaded.groups?.["path"], "the URL's path");
                    const path = join(file.fileName, literal);
                    const start = loaded.index + "new URL(".length;
                    if (own.has(path)) {
                        const end = start + literal.length + 2;
                        spans.push({ start, end, isQuoted: true, target: { path } });
                    }
                }

                // digest the code without own imports
                const written = rewrite(code, spans, (span) =>
                    "path" in span.target
                        ? CHUNK_PLACEHOLDER
                        : JSON.stringify(`./${span.target.digest}.js`),
                );

                return { file, code, spans, digest: await Digest.of(written, crypto) };
            }),
        );
        const byPath = new Map(read.map((each) => [each.file.fileName, each]));

        // digest with imported code
        const shapes = new Map<string, Digest>();
        for (const each of read) {
            const targets = each.spans.flatMap((span) =>
                "path" in span.target
                    ? [present(byPath.get(span.target.path), "the imported chunk").digest]
                    : [],
            );
            shapes.set(each.file.fileName, await Digest.json([each.digest, targets], crypto));
        }

        // digest with reached shapes
        const digests = new Map<string, Digest>();
        for (const each of read) {
            const reached = [...reach(each.file.fileName, byPath)]
                .map((path) => present(shapes.get(path), "the reached chunk's shape"))
                .toSorted();
            const shape = present(shapes.get(each.file.fileName), "the chunk's shape");
            digests.set(each.file.fileName, await Digest.json([shape, reached], crypto));
        }

        // rewrite imports by digest
        const digested = new Map<string, DigestedChunk>();
        for (const each of read) {
            const digest = present(digests.get(each.file.fileName), "the chunk's digest");
            const code = rewrite(each.code, each.spans, (span) =>
                JSON.stringify(
                    `./${"path" in span.target ? present(digests.get(span.target.path), "the imported chunk's digest") : span.target.digest}.js`,
                ),
            );
            const comment =
                each.file.map === undefined ? "" : `//# sourceMappingURL=${digest}.js.map\n`;
            digested.set(each.file.fileName, {
                digest,
                code: `${code}${comment}`,
                map: each.file.map,
            });
        }

        return digested;
    }

    /** Read a stored bundle's form by its digest. */
    static async #stored(digest: Digest, store: BuildStore): Promise<BundleForm> {
        const text = new TextDecoder().decode(await store.bytes(digest));

        return form.parse(JSON.parse(text));
    }

    /** Make the stored form. */
    static #form(bundle: Pick<Bundle, BundleField>): BundleForm {
        // list the blob of each chunk and asset
        const chunks = [...bundle.chunks].map(
            ([digest, chunk]) =>
                [digest, { code: chunk.code.digest, map: chunk.map?.digest ?? null }] as const,
        );
        const assets = [...bundle.assets].map(([path, blob]) => [path, blob.digest] as const);

        return {
            runtime: bundle.runtime,
            images: [...bundle.images],
            below: [...bundle.below],
            chunks: Object.fromEntries(chunks),
            exports: Object.fromEntries(
                [...bundle.exports].map(([key, each]) => [
                    key,
                    {
                        chunk: each.chunk,
                        names: [...each.names],
                        stylesheets: [...each.stylesheets],
                    },
                ]),
            ),
            imports: Object.fromEntries(
                [...bundle.imports].map(([key, each]) => [
                    key,
                    { chunk: each.chunk, names: [...each.names] },
                ]),
            ),
            assets: Object.fromEntries(assets),
        };
    }
}

/** A blob of a bundle: its digest, and its bytes read on first use. */
export class BundleBlob {
    /** The digest of its bytes. */
    readonly digest: Digest;
    /** Read its bytes. */
    readonly #read: () => Promise<Uint8Array<ArrayBuffer>>;
    /** Its bytes once read. */
    #bytes: Promise<Uint8Array<ArrayBuffer>> | undefined;

    /** Set a blob's digest and how its bytes are read. */
    private constructor(digest: Digest, read: () => Promise<Uint8Array<ArrayBuffer>>) {
        this.digest = digest;
        this.#read = read;
    }

    /** Digest some bytes as a blob. */
    static async of(bytes: Uint8Array<ArrayBuffer>, crypto: DigestCrypto): Promise<BundleBlob> {
        return new BundleBlob(await Digest.of(bytes, crypto), async () => bytes);
    }

    /** Read a blob from a store by its digest, on first use. */
    static stored(digest: Digest, store: BuildStore): BundleBlob {
        return new BundleBlob(digest, () => store.bytes(digest));
    }

    /** Read the bytes, once. */
    bytes(): Promise<Uint8Array<ArrayBuffer>> {
        this.#bytes ??= this.#read();

        return this.#bytes;
    }

    /** Read the bytes as UTF-8 text. */
    async text(): Promise<string> {
        return new TextDecoder().decode(await this.bytes());
    }
}

/** A chunk with its digest, before the link keys it. */
export interface DigestedChunk {
    /** The digest. */
    readonly digest: Digest;
    /** Its code, importing chunks by digest. */
    readonly code: string;
    /** Its source map, absent for an empty chunk. */
    readonly map: string | undefined;
}

/** An import span in a chunk. */
interface Span {
    /** Where the specifier starts. */
    readonly start: number;
    /** Where the specifier ends. */
    readonly end: number;
    /** Whether the span includes its quotes. */
    readonly isQuoted: boolean;
    /** The imported chunk. */
    readonly target: { readonly path: string } | { readonly digest: Digest };
}

/** Replace each span's specifier. */
function rewrite(code: string, spans: readonly Span[], specifier: (span: Span) => string): string {
    // rewrite each span
    const pieces: string[] = [];
    let end = 0;
    for (const span of spans.toSorted((left, right) => left.start - right.start)) {
        const quoted = specifier(span);
        pieces.push(code.slice(end, span.start), span.isQuoted ? quoted : quoted.slice(1, -1));
        end = span.end;
    }
    pieces.push(code.slice(end));

    return pieces.join("");
}

/** List the chunks a chunk reaches. */
function reach(
    path: string,
    chunks: ReadonlyMap<string, { readonly spans: readonly Span[] }>,
): Set<string> {
    // follow each chunk's imports once
    const reached = new Set<string>();
    const pending = [path];
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
        for (const span of chunks.get(next)?.spans ?? []) {
            if ("path" in span.target && !reached.has(span.target.path)) {
                reached.add(span.target.path);
                pending.push(span.target.path);
            }
        }
    }
    reached.delete(path);

    return reached;
}

/** Read a chunk specifier's digest. */
function chunkOf(specifier: string): Digest | undefined {
    const named = specifier.startsWith("./")
        ? CHUNK_FILE.exec(specifier.slice(2))?.groups
        : undefined;

    return named === undefined || named["map"] !== undefined
        ? undefined
        : Digest.parse(named["digest"]);
}

/** Resolve a relative import. */
function join(fileName: string, specifier: string): string {
    return new URL(specifier, `${CHUNK_BASE}${fileName}`).pathname.slice(1);
}
