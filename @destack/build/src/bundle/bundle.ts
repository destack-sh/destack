import { MediaType } from "@destack/package/file";
import {
    type BuildLayer,
    BuildManifest,
    MAP_SUFFIX,
    parseImports,
} from "@destack/package/manifest";
import { canonicalize, Digest, type DigestCrypto, Format, present, schema } from "@destack/schema";
import { BuildError } from "../error/index.ts";
import { BuildObject } from "../store/object.ts";
import type { BuildStore } from "../store/store.ts";

/** The file name of a chunk or its source map. */
const CHUNK_FILE = /^(?<digest>[0-9a-f]{64})\.js(?<map>\.map)?$/u;

/** The format of a bundle, raised when linking or Rolldown changes. */
export const BUNDLE_FORMAT = new Format("@destack/build", "bundle", { current: 8, oldest: 8 });

/** The runtimes whose code links into bundles. */
export const BUNDLE_RUNTIMES = ["browser", "workerd"] as const;

/** The directory of a bundle's assets that origins publish by name below their asset path. */
const PUBLISHED_DIRECTORY = "published";

/** The name of a whole-module import. */
export const WHOLE_MODULE = "*";

/** The directory of attached bundles. */
const BUNDLES_DIRECTORY = "bundle/";

/** The directory of this format's attached bundles. */
const BUNDLE_DIRECTORY = `${BUNDLES_DIRECTORY}${String(BUNDLE_FORMAT.current)}/`;

/** The form's file name in a bundle directory. */
const FORM_FILE = "bundle.json";

/** The base URL of chunk imports. */
const CHUNK_BASE = "file:///";

/** The path of an attached bundle's form in any format, so a form of another format is refused. */
const ATTACHED_FORM = new RegExp(
    `^${BUNDLES_DIRECTORY}(?:0|[1-9]\\d*)/[0-9a-f]{64}/bundle\\.json$`,
    "u",
);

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
export const BundleForm = schema.object({
    /** The form's format. */
    format: BUNDLE_FORMAT.field(),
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
export type BundleForm = schema.Infer<typeof BundleForm>;

/** A runtime whose code links into bundles. */
export type BundleRuntime = (typeof BUNDLE_RUNTIMES)[number];

/** The content of a bundle a link makes: its chunks' code and maps, and its assets' bytes. */
export interface BundleContent {
    /** The runtime of its code. */
    readonly runtime: BundleRuntime;
    /** The images it links. */
    readonly images: readonly Digest[];
    /** The bundles its imports resolve to. */
    readonly below: readonly Digest[];
    /** The chunks' code and source maps by digest. */
    readonly chunks: ReadonlyMap<
        Digest,
        { readonly code: string; readonly map: string | undefined }
    >;
    /** The exports by key. */
    readonly exports: Bundle["exports"];
    /** The imports from lower bundles. */
    readonly imports: Bundle["imports"];
    /** The assets' bytes by path. */
    readonly assets: ReadonlyMap<string, Uint8Array<ArrayBuffer>>;
}

/** The fields of a bundle its digest covers. */
type BundleField = "runtime" | "images" | "below" | "chunks" | "exports" | "imports" | "assets";

/** Where a bundle's blobs lie: in a link's memory, a layer or a store, verified on read. */
type BundleBlobs =
    | {
          /** Blobs a link made. */
          readonly kind: "linked";
          /** The blobs' bytes by digest. */
          readonly bytes: ReadonlyMap<Digest, Uint8Array<ArrayBuffer>>;
      }
    | {
          /** Blobs in a layer, which every store over it shares. */
          readonly kind: "layered";
          /** The layer. */
          readonly layer: BuildLayer;
          /** The crypto verifying them. */
          readonly crypto: DigestCrypto;
      }
    | {
          /** Blobs in a store. */
          readonly kind: "stored";
          /** The store. */
          readonly store: BuildStore;
      };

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
    /** The blobs of each chunk's code and source map, by the chunk's digest. */
    readonly chunks: ReadonlyMap<
        Digest,
        { readonly code: Digest; readonly map: Digest | undefined }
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
    /** The blob of each asset, by path. */
    readonly assets: ReadonlyMap<string, Digest>;
    /** Where the blobs lie. */
    readonly #blobs: BundleBlobs;

    /** Keep a bundle's digest, its form and where its blobs lie. */
    private constructor(digest: Digest, form: BundleForm, blobs: BundleBlobs) {
        // keep the form's fields as maps
        this.digest = digest;
        this.runtime = form.runtime;
        this.images = form.images;
        this.below = form.below;
        this.chunks = new Map(
            Object.entries(form.chunks).map(([chunk, each]) => [
                Digest.parse(chunk),
                { code: each.code, map: each.map ?? undefined },
            ]),
        );
        this.exports = new Map(Object.entries(form.exports));
        this.imports = new Map(Object.entries(form.imports));
        this.assets = new Map(Object.entries(form.assets));
        this.#blobs = blobs;
    }

    /** Make a bundle of a link's content, keeping its blobs in memory. */
    static async of(content: BundleContent, crypto: DigestCrypto): Promise<Bundle> {
        // digest each chunk's code and map, and each asset
        const bytes = new Map<Digest, Uint8Array<ArrayBuffer>>();
        const encoder = new TextEncoder();
        const blob = async (value: Uint8Array<ArrayBuffer>) => {
            const digest = await Digest.of(value, crypto);
            bytes.set(digest, value);

            return digest;
        };
        const chunks = new Map<
            Digest,
            { readonly code: Digest; readonly map: Digest | undefined }
        >();
        for (const [digest, chunk] of content.chunks) {
            const code = await blob(encoder.encode(chunk.code));
            const map = chunk.map === undefined ? undefined : await blob(encoder.encode(chunk.map));
            chunks.set(digest, { code, map });
        }
        const assets = new Map<string, Digest>();
        for (const [path, value] of content.assets) {
            assets.set(path, await blob(value));
        }

        // digest the form over the blobs
        const form = Bundle.#form({ ...content, chunks, assets });

        return new Bundle(await Digest.json(form, crypto), form, { kind: "linked", bytes });
    }

    /** Read a bundle's attachment directory. */
    static async directory(
        fields: Pick<Bundle, "runtime" | "images" | "below">,
        crypto: DigestCrypto,
    ): Promise<string> {
        const { runtime, images, below } = fields;
        const digest = await Digest.json(
            { format: BUNDLE_FORMAT.tag, runtime, images, below },
            crypto,
        );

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

    /** Read the path of an asset an origin publishes by name below its asset path. */
    static published(name: string): string {
        return `${PUBLISHED_DIRECTORY}/${name}`;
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
        const forms = await Promise.all(
            store.layer.bundles.map(async (digest) => ({
                digest,
                form: await Bundle.#stored(digest, store),
            })),
        );
        const shipped = forms.find(
            (each) =>
                each.form.runtime === runtime &&
                each.form.images.join() === images.join() &&
                each.form.below.join() === below.join(),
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

        // bind its form to the images, over the same blobs
        const cached = await Bundle.read(stored.form, store);
        const form = { ...Bundle.#form(cached), images: [...images] };

        return new Bundle(await Digest.json(form, store.environment.crypto), form, cached.#blobs);
    }

    /** List an image's bundles. */
    static async attached(image: Digest, store: BuildStore): Promise<Bundle[]> {
        const files = await store.attachments(image);
        const forms = files.filter((file) => ATTACHED_FORM.test(file.path));

        return await Promise.all(forms.map((file) => Bundle.read(file.digest, store)));
    }

    /** Read a layer's platform bundle for a runtime, which the layer parses once. */
    static async platform(
        runtime: BundleRuntime,
        layer: BuildLayer,
        crypto: DigestCrypto,
    ): Promise<Bundle> {
        // find the layer's base bundle
        const bundles = await Promise.all(
            layer.bundles.map((digest) => Bundle.#layered(digest, layer, crypto)),
        );
        const platforms = bundles.filter(
            (bundle) => bundle.runtime === runtime && bundle.below.length === 0,
        );
        const [platform] = platforms;
        if (platform === undefined || platforms.length > 1) {
            throw BuildError.of(
                "LINK_INVALID",
                `layer is invalid: it ships '${String(platforms.length)}' platform bundles for '${runtime}', not one`,
            );
        }

        return platform;
    }

    /** Read a bundle by its digest, a layered one once per layer, reading its blobs as asked. */
    static async read(digest: Digest, store: BuildStore): Promise<Bundle> {
        // take a layered bundle from the layer
        const { layer, environment } = store;
        if (layer.bundles.includes(digest)) {
            return await Bundle.#layered(digest, layer, environment.crypto);
        }

        // read the form, refusing bytes of another digest
        const bytes = await store.bytes(digest);
        await Bundle.#verify(digest, bytes, digest, store.environment.crypto);
        const form = Bundle.#parse(digest, bytes);

        return new Bundle(digest, form, { kind: "stored", store });
    }

    /** Read a layered bundle once per layer. */
    static #layered(digest: Digest, layer: BuildLayer, crypto: DigestCrypto): Promise<Bundle> {
        const context = { digest, layer, crypto };

        return present(
            layer.derive(digest, Bundle.#derive, context),
            `the layered bundle ${digest}`,
        );
    }

    /** Derive a layered bundle from its form's bytes, refusing bytes of another digest. */
    static readonly #derive = async (
        bytes: Uint8Array<ArrayBuffer>,
        context: {
            readonly digest: Digest;
            readonly layer: BuildLayer;
            readonly crypto: DigestCrypto;
        },
    ): Promise<Bundle> => {
        // verify the form's bytes, then parse it
        const { digest, layer, crypto } = context;
        await Bundle.#verify(digest, bytes, digest, crypto);
        const form = Bundle.#parse(digest, bytes);

        return new Bundle(digest, form, { kind: "layered", layer, crypto });
    };

    /** Parse a bundle's form, refusing one of another format with each issue's path and message. */
    static #parse(digest: Digest, bytes: Uint8Array<ArrayBuffer>): BundleForm {
        // parse the form
        const parsed = BundleForm.safeParse(JSON.parse(new TextDecoder().decode(bytes)));
        if (!parsed.success) {
            const issues = parsed.error.issues.map(
                (issue) => `${issue.path.join(".")}: ${issue.message}`,
            );
            throw BuildError.of(
                "BUNDLE_INVALID",
                `bundle '${digest}' is invalid: '${issues.join("; ")}'`,
                { cause: parsed.error },
            );
        }

        return parsed.data;
    }

    /** Report whether the bundle has a file at a path: a chunk, its source map or an asset. */
    has(path: string): boolean {
        // answer an asset by its path
        const named = CHUNK_FILE.exec(path)?.groups;
        if (named === undefined) {
            return this.assets.has(path);
        }

        // answer a chunk, or its source map
        const chunk = this.chunks.get(Digest.parse(named["digest"]));

        return named["map"] === undefined ? chunk !== undefined : chunk?.map !== undefined;
    }

    /** Read a file by path, absent for a path outside the bundle. */
    file(path: string): Promise<Uint8Array<ArrayBuffer>> | undefined {
        // find the file's blob: an asset's, or a chunk's code or map
        const named = CHUNK_FILE.exec(path)?.groups;
        const chunk =
            named === undefined ? undefined : this.chunks.get(Digest.parse(named["digest"]));
        const blob =
            named === undefined
                ? this.assets.get(path)
                : named["map"] === undefined
                  ? chunk?.code
                  : chunk?.map;

        return blob === undefined ? undefined : this.#file(path, blob);
    }

    /** Read a file's blob, refusing a source map its layer dropped. */
    async #file(path: string, blob: Digest): Promise<Uint8Array<ArrayBuffer>> {
        if (path.endsWith(MAP_SUFFIX) && this.#blobs.kind === "layered") {
            this.#blobs.layer.requireMaps(path);
        }

        return await this.#blob(blob);
    }

    /** Read a chunk's code. */
    async code(chunk: Digest): Promise<string> {
        const blobs = present(this.chunks.get(chunk), `chunk '${chunk}' of '${this.digest}'`);

        return new TextDecoder().decode(await this.#blob(blobs.code));
    }

    /** Read the whole content: each chunk's code and map, and each asset's bytes. */
    async content(): Promise<BundleContent> {
        // read the chunks and the assets
        const decoder = new TextDecoder();
        const text = async (blob: Digest) => decoder.decode(await this.#blob(blob));
        const chunks = new Map<
            Digest,
            { readonly code: string; readonly map: string | undefined }
        >();
        for (const [digest, blobs] of this.chunks) {
            const map = blobs.map === undefined ? undefined : await text(blobs.map);
            chunks.set(digest, { code: await text(blobs.code), map });
        }
        const assets = new Map<string, Uint8Array<ArrayBuffer>>();
        for (const [path, blob] of this.assets) {
            assets.set(path, await this.#blob(blob));
        }

        return {
            runtime: this.runtime,
            images: this.images,
            below: this.below,
            chunks,
            exports: this.exports,
            imports: this.imports,
            assets,
        };
    }

    /** Read a blob: a link's in memory, or a store's, refusing bytes of another digest. */
    async #blob(digest: Digest): Promise<Uint8Array<ArrayBuffer>> {
        // answer a link's blob
        const blobs = this.#blobs;
        if (blobs.kind === "linked") {
            return present(blobs.bytes.get(digest), `blob '${digest}' of '${this.digest}'`);
        }

        // read a layered or stored one and verify it
        const bytes =
            blobs.kind === "layered"
                ? await present(blobs.layer.read(digest), `blob '${digest}' of '${this.digest}'`)
                : await blobs.store.bytes(digest);
        const crypto = blobs.kind === "layered" ? blobs.crypto : blobs.store.environment.crypto;
        await Bundle.#verify(this.digest, bytes, digest, crypto);

        return bytes;
    }

    /** Refuse a bundle's blob whose bytes digest to another digest. */
    static async #verify(
        bundle: Digest,
        bytes: Uint8Array<ArrayBuffer>,
        digest: Digest,
        crypto: DigestCrypto,
    ): Promise<void> {
        const read = await Digest.of(bytes, crypto);
        if (read !== digest) {
            throw BuildError.of(
                "LINK_INVALID",
                `bundle '${bundle}' is invalid: blob '${digest}' digests to '${read}'`,
            );
        }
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
                bundles.find((bundle) => bundle.chunks.has(digest)),
                `chunk '${digest}'`,
            ).code(digest);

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

    /** Link the chunks over other lower bundles, refusing an import they do not export. */
    async relink(below: readonly Bundle[], store: BuildStore): Promise<Bundle> {
        // map old chunks to new
        const image = present(this.images[0], "an image");
        const exported = Bundle.exported(below);
        const moved = new Map<Digest, Digest>();
        const imports = new Map<
            string,
            { readonly chunk: Digest; readonly names: readonly string[] }
        >();
        for (const [specifier, imported] of this.imports) {
            const target = Bundle.resolve(exported, specifier, imported.names, image);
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
        const { crypto } = store.environment;
        const content = await this.content();
        const files = [...content.chunks].map(([digest, chunk]) => ({
            fileName: `${digest}.js`,
            code: chunk.code,
            map: chunk.map,
        }));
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
                ...content,
                below: below.map((each) => each.digest),
                chunks: Bundle.chunked(digested),
                exports,
                imports,
            },
            crypto,
        );
    }

    /** Cache the bundle under a link key, retaining its blobs, which are stored already. */
    async cache(key: Digest, store: BuildStore): Promise<void> {
        await store.cache.set(key, {
            kind: "bundle",
            form: this.digest,
            blobs: [...this.chunks.values()]
                .flatMap((chunk) =>
                    chunk.map === undefined ? [chunk.code] : [chunk.code, chunk.map],
                )
                .concat([...this.assets.values()]),
        });
    }

    /** Store the files the store lacks, then attach them all to the first image. */
    async attach(store: BuildStore): Promise<void> {
        // find the files the store has, by their byte counts
        const listed = this.files();
        const sizes = await store.sizes(listed.map((file) => file.digest));

        // write the missing ones once, as a registry skips the blobs it has
        const missing = [...new Set(listed.map((file) => file.digest))].filter(
            (digest) => !sizes.has(digest),
        );
        const written = await Promise.all(
            missing.map(async (digest) => ({ digest, bytes: await this.#bytes(digest) })),
        );
        await store.write(BuildObject.files(written));
        for (const { digest, bytes } of written) {
            sizes.set(digest, bytes.byteLength);
        }

        // attach them to the first image
        const directory = await Bundle.directory(this, store.environment.crypto);
        const attached = listed.map(({ path, digest }) => ({
            path: `${directory}${path}`,
            digest,
            size: present(sizes.get(digest), `the size of '${digest}'`),
            mediaType: MediaType.of(path),
        }));
        await store.attach(present(this.images[0], "an image"), attached);
    }

    /** List the files by path and digest: the form, each chunk's code and map, and each asset. */
    files(): { readonly path: string; readonly digest: Digest }[] {
        return [
            { path: FORM_FILE, digest: this.digest },
            ...[...this.chunks].flatMap(([digest, chunk]) => [
                { path: `${digest}.js`, digest: chunk.code },
                ...(chunk.map === undefined
                    ? []
                    : [{ path: `${digest}.js.map`, digest: chunk.map }]),
            ]),
            ...[...this.assets].map(([path, digest]) => ({ path, digest })),
        ];
    }

    /** Read a file's bytes by its digest: the form's canonical bytes, else a blob. */
    async #bytes(digest: Digest): Promise<Uint8Array<ArrayBuffer>> {
        return digest === this.digest
            ? new TextEncoder().encode(canonicalize(Bundle.#form(this)))
            : await this.#blob(digest);
    }

    /** Key digested chunks by their digests. */
    static chunked(digested: ReadonlyMap<string, DigestedChunk>): BundleContent["chunks"] {
        return new Map(
            [...digested.values()].map((chunk) => [
                chunk.digest,
                { code: chunk.code, map: chunk.map },
            ]),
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

    /** Resolve an import of an image's bundle against the lower exports, refusing one they lack. */
    static resolve(
        exported: ReadonlyMap<
            string,
            { readonly chunk: Digest; readonly names: readonly string[] }
        >,
        specifier: string,
        names: readonly string[],
        image: Digest,
    ): { readonly chunk: Digest; readonly names: readonly string[] } {
        // refuse a missing specifier
        const target = exported.get(specifier);
        if (target === undefined) {
            throw BuildError.of(
                "LINK_INVALID",
                `bundle of image '${image}' is invalid: the bundles below do not export '${specifier}'`,
            );
        }

        // refuse a missing name
        const missing = names.filter(
            (name) => name !== WHOLE_MODULE && !target.names.includes(name),
        );
        if (missing.length > 0) {
            throw BuildError.of(
                "LINK_INVALID",
                `bundle of image '${image}' is invalid: '${specifier}' does not export '${missing.join("', '")}'`,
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
        // read the stored bytes as text
        const text = new TextDecoder().decode(await store.bytes(digest));

        // read the form, refusing one of another format with each issue's path and message
        const parsed = BundleForm.safeParse(JSON.parse(text));
        if (!parsed.success) {
            const issues = parsed.error.issues.map(
                (issue) => `${issue.path.join(".")}: ${issue.message}`,
            );
            throw BuildError.of(
                "BUNDLE_INVALID",
                `bundle '${digest}' is invalid: '${issues.join("; ")}'`,
                { cause: parsed.error },
            );
        }

        return parsed.data;
    }

    /** Make the stored form of a bundle's fields. */
    static #form(bundle: Pick<Bundle, BundleField>): BundleForm {
        return {
            format: BUNDLE_FORMAT.tag,
            runtime: bundle.runtime,
            images: [...bundle.images],
            below: [...bundle.below],
            chunks: Object.fromEntries(
                [...bundle.chunks].map(([digest, each]) => [
                    digest,
                    { code: each.code, map: each.map ?? null },
                ]),
            ),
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
            assets: Object.fromEntries(bundle.assets),
        };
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
