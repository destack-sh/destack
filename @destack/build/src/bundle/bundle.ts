import { PackageId, PackageRole } from "@destack/package";
import { MediaType } from "@destack/package/file";
import type { Runtime } from "@destack/package/runtime";
import {
    type BuildLayer,
    BuildManifest,
    MAP_SUFFIX,
    parseImports,
} from "@destack/package/manifest";
import {
    canonicalize,
    Digest,
    type DigestCrypto,
    Format,
    JsonValue,
    nth,
    present,
    schema,
} from "@destack/schema";
import { BuildError } from "../error/index.ts";
import { BuildObject } from "../store/object.ts";
import type { BuildStore } from "../store/store.ts";

/** The file name of a chunk or its source map. */
const CHUNK_FILE = /^(?<digest>[0-9a-f]{64})\.js(?<map>\.map)?$/u;

/** The format of a bundle's stored form, raised when its shape changes. */
export const BUNDLE_FORMAT = new Format("@destack/build", "bundle", {
    current: 12,
    oldest: 11,
    first: 1,
    steps: {
        /** Read a form linked before Link exposed only package imports, whose shape is the same. */
        11: (value) => value,
    },
});

/** The cache key of linked bundles, raised when linking or Rolldown changes what a link writes. */
export const LINK_CACHE_KEY = 12;

/** The runtimes whose code links into bundles. */
export const BUNDLE_RUNTIMES = ["browser", "workerd"] as const;

/** The directory of a bundle's assets that origins publish by name below their asset path. */
const PUBLISHED_DIRECTORY = "published";

/** The name of a whole-module import. */
export const WHOLE_MODULE = "*";

/** The directory of attached bundles. */
const BUNDLES_DIRECTORY = "bundle/";

/** The directory of the bundles this code links. */
const BUNDLE_DIRECTORY = `${BUNDLES_DIRECTORY}${String(LINK_CACHE_KEY)}/`;

/** The form's file name in a bundle directory. */
const FORM_FILE = "bundle.json";

/** The directory of the forms below a bundle, each under the package of its first image. */
export const BELOW_DIRECTORY = "below/";

/** The base URL of chunk imports. */
const CHUNK_BASE = "file:///";

/** The path of an attached bundle's form in any format, so a form of another format is refused. */
const ATTACHED_FORM = new RegExp(
    `^${BUNDLES_DIRECTORY}(?:0|[1-9]\\d*)/[0-9a-f]{64}/bundle\\.json$`,
    "u",
);

/** The path of a form attached below a bundle in any format, under its first image's package. */
const BELOW_FORM = new RegExp(
    `^${BUNDLES_DIRECTORY}(?:0|[1-9]\\d*)/[0-9a-f]{64}/${BELOW_DIRECTORY}(?<packageId>[^/]+)/[0-9a-f]{64}\\.json$`,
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
export const BuildBundleForm = schema.object({
    /** The form's format. */
    format: BUNDLE_FORMAT.field(),
    /** The runtime of its code. */
    runtime: schema.enum(BUNDLE_RUNTIMES),
    /** The images it links. */
    images: schema.array(Digest).min(1),
    /** The bundles below. */
    below: schema.array(Digest),
    /** The blobs of each chunk's code and source map, and the chunks it imports. */
    chunks: schema.record(
        Digest,
        schema.object({
            code: Digest,
            map: Digest.nullable(),
            imports: schema.array(Digest),
            dynamicImports: schema.array(Digest),
        }),
    ),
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
export type BuildBundleForm = schema.Infer<typeof BuildBundleForm>;

/** A runtime whose code links into bundles. */
export type BuildBundleRuntime = (typeof BUNDLE_RUNTIMES)[number];

/** The content of a bundle a link makes: its chunks' code and maps, and its assets' bytes. */
export interface BuildBundleContent {
    /** The runtime of its code. */
    readonly runtime: BuildBundleRuntime;
    /** The images it links. */
    readonly images: readonly Digest[];
    /** The bundles its imports resolve to. */
    readonly below: readonly BuildBundle[];
    /** The chunks' code, source maps and imported chunks by digest. */
    readonly chunks: ReadonlyMap<Digest, ChunkContent>;
    /** The exports by key. */
    readonly exports: BuildBundle["exports"];
    /** The imports from lower bundles. */
    readonly imports: BuildBundle["imports"];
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
export class BuildBundle {
    /** The digest of the stored form. */
    readonly digest: Digest;
    /** The runtime of its code. */
    readonly runtime: BuildBundleRuntime;
    /** The images it links. */
    readonly images: readonly Digest[];
    /** The bundles its imports resolve to. */
    readonly below: readonly BuildBundle[];
    /** The blobs of each chunk's code and source map, and its imported chunks, by digest. */
    readonly chunks: ReadonlyMap<Digest, ChunkBlobs>;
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

    /** Make a bundle of its digest, its form, where its blobs lie and the bundles below. */
    private constructor(
        digest: Digest,
        form: BuildBundleForm,
        blobs: BundleBlobs,
        below: readonly BuildBundle[],
    ) {
        // refuse bundles below other than the form's
        const digests = below.map((each) => each.digest);
        if (digests.join() !== form.below.join()) {
            throw BuildError.of(
                "LINK_INVALID",
                `bundle '${digest}' is invalid: it links over '${form.below.join("', '")}', not '${digests.join("', '")}'`,
            );
        }

        // name each chunk by one string, its key here or below, as parsing copies a digest per mention
        const keys = new Map<string, Digest>();
        for (const bundle of below.flatMap((each) => each.stack())) {
            for (const chunk of bundle.chunks.keys()) {
                keys.set(chunk, chunk);
            }
        }
        for (const chunk of Object.keys(form.chunks)) {
            keys.set(chunk, Digest.parse(chunk));
        }
        const key = (chunk: Digest) =>
            present(keys.get(chunk), `chunk '${chunk}' of bundle '${digest}'`);

        // take the form's fields as maps
        this.digest = digest;
        this.runtime = form.runtime;
        this.images = form.images;
        this.below = below;
        this.chunks = new Map(
            Object.entries(form.chunks).map(([chunk, each]) => [
                key(Digest.parse(chunk)),
                {
                    code: each.code,
                    map: each.map ?? undefined,
                    imports: each.imports.map(key),
                    dynamicImports: each.dynamicImports.map(key),
                },
            ]),
        );
        this.exports = new Map(
            Object.entries(form.exports).map(([name, each]) => [
                name,
                { ...each, chunk: key(each.chunk) },
            ]),
        );
        this.imports = new Map(
            Object.entries(form.imports).map(([name, each]) => [
                name,
                { ...each, chunk: key(each.chunk) },
            ]),
        );
        this.assets = new Map(Object.entries(form.assets));
        this.#blobs = blobs;
    }

    /** Make a bundle of a link's content, keeping its blobs in memory. */
    static async of(content: BuildBundleContent, crypto: DigestCrypto): Promise<BuildBundle> {
        // digest each chunk's code and map, and each asset
        const bytes = new Map<Digest, Uint8Array<ArrayBuffer>>();
        const encoder = new TextEncoder();
        const blob = async (value: Uint8Array<ArrayBuffer>) => {
            const digest = await Digest.of(value, crypto);
            bytes.set(digest, value);

            return digest;
        };
        const chunks = new Map<Digest, ChunkBlobs>();
        for (const [digest, chunk] of content.chunks) {
            const code = await blob(encoder.encode(chunk.code));
            const map = chunk.map === undefined ? undefined : await blob(encoder.encode(chunk.map));
            chunks.set(digest, { ...chunk, code, map });
        }
        const assets = new Map<string, Digest>();
        for (const [path, value] of content.assets) {
            assets.set(path, await blob(value));
        }

        // digest the form over the blobs
        const form = BuildBundle.#form({ ...content, chunks, assets });
        const digest = await Digest.json(form, crypto);

        return new BuildBundle(digest, form, { kind: "linked", bytes }, content.below);
    }

    /** Read a bundle's attachment directory. */
    static async directory(
        fields: Pick<BuildBundle, "runtime" | "images" | "below">,
        crypto: DigestCrypto,
    ): Promise<string> {
        // digest the fields, the bundles below by their digests
        const { runtime, images } = fields;
        const below = fields.below.map((each) => each.digest);
        const digest = await Digest.json(
            { cacheKey: LINK_CACHE_KEY, runtime, images, below },
            crypto,
        );

        return `${BUNDLE_DIRECTORY}${digest}/`;
    }

    /** Report whether an image is an app with code for a runtime. */
    static isApp(root: BuildManifest, runtime: BuildBundleRuntime): boolean {
        return root.role === "app" && BuildManifest.outputs(root, runtime).length > 0;
    }

    /** Report whether an attachment path lies in a bundle. */
    static isPath(path: string): boolean {
        return path.startsWith(BUNDLES_DIRECTORY);
    }

    /** Report whether an image belongs to the platform bundle: every builtin and library. */
    static isPlatform(root: BuildManifest): boolean {
        return PackageRole.isEngine(root.role);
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
        fields: Pick<BuildBundle, "runtime" | "images" | "below">,
        store: BuildStore,
    ): Promise<BuildBundle | undefined> {
        // read the first image's bundle
        const { runtime, images } = fields;
        const below = fields.below.map((each) => each.digest);
        const directory = await BuildBundle.directory(fields, store.environment.crypto);
        const [first] = images;
        const attached = await store.attachment(
            present(first, "an image"),
            `${directory}${FORM_FILE}`,
        );
        if (attached !== undefined) {
            return await BuildBundle.read(attached.digest, store);
        }

        // else take the layer's by its link
        const shipped = store.layer.bundles.find(
            (each) =>
                each.runtime === runtime &&
                each.images.join() === images.join() &&
                each.below.join() === below.join(),
        );

        return shipped === undefined ? undefined : await BuildBundle.read(shipped.digest, store);
    }

    /** Read the bundle a link key caches, bound to images and bundles below, absent on a miss. */
    static async cached(
        key: Digest,
        fields: Pick<BuildBundle, "images" | "below">,
        store: BuildStore,
    ): Promise<BuildBundle | undefined> {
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

        // bind its form to the images and the bundles below, over the same blobs
        const cached = await BuildBundle.read(stored.form, store);
        const { images, below } = fields;
        const form = {
            ...BuildBundle.#form(cached),
            images: [...images],
            below: below.map((each) => each.digest),
        };
        const digest = await Digest.json(form, store.environment.crypto);

        return new BuildBundle(digest, form, cached.#blobs, below);
    }

    /** List an image's bundles. */
    static async attached(image: Digest, store: BuildStore): Promise<BuildBundle[]> {
        const files = await store.attachments(image);
        const forms = files.filter((file) => ATTACHED_FORM.test(file.path));

        return await Promise.all(forms.map((file) => BuildBundle.read(file.digest, store)));
    }

    /** Take the bundle runtimes among a machine's targets. */
    static runtimes(targets: readonly Runtime[]): BuildBundleRuntime[] {
        return BUNDLE_RUNTIMES.filter((runtime) => targets.includes(runtime));
    }

    /** Take the runtimes a layer bundles its platform for. */
    static bundled(layer: BuildLayer): BuildBundleRuntime[] {
        const platforms = layer.bundles.filter((bundle) => bundle.below.length === 0);

        return BuildBundle.runtimes(platforms.map((bundle) => bundle.runtime));
    }

    /** Read a layer's platform bundle for a runtime, which the layer parses once. */
    static async platform(
        runtime: BuildBundleRuntime,
        layer: BuildLayer,
        crypto: DigestCrypto,
    ): Promise<BuildBundle> {
        // find the layer's base bundle by its link, parsing only it
        const platforms = layer.bundles.filter(
            (bundle) => bundle.runtime === runtime && bundle.below.length === 0,
        );
        const [platform] = platforms;
        if (platform === undefined || platforms.length > 1) {
            throw BuildError.of(
                "LINK_INVALID",
                `layer is invalid: it ships '${String(platforms.length)}' platform bundles for '${runtime}', not one`,
            );
        }

        return await BuildBundle.#layered(platform.digest, layer, crypto);
    }

    /** Read a bundle and the bundles below it, a layered one once per layer, its blobs as asked. */
    static async read(digest: Digest, store: BuildStore): Promise<BuildBundle> {
        // take a layered bundle from the layer
        const { layer, environment } = store;
        if (layer.hasBundle(digest)) {
            return await BuildBundle.#layered(digest, layer, environment.crypto);
        }

        // read the form, refusing bytes of another digest
        const bytes = await store.bytes(digest);
        await BuildBundle.#verify(digest, bytes, digest, store.environment.crypto);
        const form = BuildBundle.#parse(digest, bytes);
        const below = await Promise.all(form.below.map((each) => BuildBundle.read(each, store)));

        return new BuildBundle(digest, form, { kind: "stored", store }, below);
    }

    /** Read a layered bundle once per layer. */
    static #layered(digest: Digest, layer: BuildLayer, crypto: DigestCrypto): Promise<BuildBundle> {
        const context = { digest, layer, crypto };

        return present(
            layer.derive(digest, BuildBundle.#derive, context),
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
    ): Promise<BuildBundle> => {
        // verify the form's bytes, then parse it
        const { digest, layer, crypto } = context;
        await BuildBundle.#verify(digest, bytes, digest, crypto);
        const form = BuildBundle.#parse(digest, bytes);
        const below = await Promise.all(
            form.below.map((each) => BuildBundle.#layered(each, layer, crypto)),
        );

        return new BuildBundle(digest, form, { kind: "layered", layer, crypto }, below);
    };

    /** Parse a bundle's form, refusing one of another format with each issue's path and message. */
    static #parse(digest: Digest, bytes: Uint8Array<ArrayBuffer>): BuildBundleForm {
        // parse the form in the current format
        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- JSON text parses to a JSON value
        const json = JSON.parse(new TextDecoder().decode(bytes)) as JsonValue;
        const upgraded = JsonValue.isObject(json) ? BUNDLE_FORMAT.upgrade(json) : json;
        const parsed = BuildBundleForm.safeParse(upgraded);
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
    async content(): Promise<BuildBundleContent> {
        // read the chunks and the assets
        const decoder = new TextDecoder();
        const text = async (blob: Digest) => decoder.decode(await this.#blob(blob));
        const chunks = new Map<Digest, ChunkContent>();
        for (const [digest, blobs] of this.chunks) {
            const map = blobs.map === undefined ? undefined : await text(blobs.map);
            chunks.set(digest, { ...blobs, code: await text(blobs.code), map });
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
        await BuildBundle.#verify(this.digest, bytes, digest, crypto);

        return bytes;
    }

    /** Read the package of the bundle's first image. */
    async #package(store: BuildStore): Promise<PackageId> {
        // take the first image and where the bundle reads its blobs
        const blobs = this.#blobs;
        const digest = present(this.images[0], "an image");
        let manifest: BuildManifest;

        // read the first image's manifest from the layer shipping the bundle
        if (blobs.kind === "layered") {
            const image = present(blobs.layer.image(digest), `image '${digest}'`);
            manifest = await present(blobs.layer.manifest(image.root), `manifest '${image.root}'`);
        }
        // else from the bundle's store, or the linking one for a fresh link
        else {
            const reader = blobs.kind === "stored" ? blobs.store : store;
            manifest = await reader.get((await reader.image(digest)).root);
        }

        // require a package of a forge, as an npm release has no forge to pull from
        const { package: released } = manifest;
        if (!("id" in released)) {
            throw BuildError.of(
                "BUNDLE_INVALID",
                `bundle '${this.digest}' is invalid: its first image is npm release '${released.name}', which no forge serves`,
            );
        }

        return released.id;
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
    head(key: string): {
        readonly script: Digest;
        readonly preloads: readonly Digest[];
        readonly stylesheets: readonly string[];
    } {
        const exported = present(this.exports.get(key), `export '${key}' of '${this.digest}'`);
        const reached = this.#imported(exported.chunk, "static");

        return {
            script: exported.chunk,
            preloads: [...reached.keys()].filter((digest) => digest !== exported.chunk),
            stylesheets: exported.stylesheets,
        };
    }

    /** Read an export's chunks by file name. */
    async modules(key: string): Promise<Map<string, string>> {
        // read the code of each chunk the export imports, from its bundle
        const exported = present(this.exports.get(key), `export '${key}' of '${this.digest}'`);
        const modules = new Map<string, string>();
        for (const [digest, bundle] of this.#imported(exported.chunk, "all")) {
            modules.set(`${digest}.js`, await bundle.code(digest));
        }

        return modules;
    }

    /** List the bundle and every bundle below it, once each. */
    stack(): BuildBundle[] {
        const stack = new Map<Digest, BuildBundle>([[this.digest, this]]);
        for (const [, bundle] of stack) {
            for (const each of bundle.below) {
                stack.set(each.digest, each);
            }
        }

        return [...stack.values()];
    }

    /** List a chunk and the chunks it imports, each with its bundle. */
    #imported(chunk: Digest, imports: "static" | "all"): Map<Digest, BuildBundle> {
        // find a chunk in this bundle or one below
        const bundles = this.stack();
        const bundleOf = (digest: Digest) =>
            present(
                bundles.find((bundle) => bundle.chunks.has(digest)),
                `chunk '${digest}'`,
            );

        // follow the recorded imports once per chunk
        const reached = new Map([[chunk, bundleOf(chunk)]]);
        for (const [digest, bundle] of reached) {
            const recorded = present(bundle.chunks.get(digest), `chunk '${digest}'`);
            const targets =
                imports === "all"
                    ? [...recorded.imports, ...recorded.dynamicImports]
                    : recorded.imports;
            for (const target of targets) {
                if (!reached.has(target)) {
                    reached.set(target, bundleOf(target));
                }
            }
        }

        return reached;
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

    /** Store the files the store lacks, then attach them and the forms below to the first image. */
    async attach(store: BuildStore): Promise<void> {
        // find the package of each bundle below, from its first image
        const below = this.stack().slice(1);
        const packages = await Promise.all(below.map((each) => each.#package(store)));

        // list its files and the form of each bundle below under that package
        const listed = [
            ...this.files().map((file) => ({ ...file, read: () => this.#bytes(file.digest) })),
            ...below.map((each, index) => ({
                path: `${BELOW_DIRECTORY}${nth(packages, index)}/${each.digest}.json`,
                digest: each.digest,
                read: () => each.#bytes(each.digest),
            })),
        ];
        const sizes = await store.sizes(listed.map((file) => file.digest));

        // write the missing ones once, as a registry skips the blobs it has
        const missing = new Map(
            listed.filter((file) => !sizes.has(file.digest)).map((file) => [file.digest, file]),
        );
        const written = await Promise.all(
            [...missing.values()].map(async ({ digest, read }) => ({
                digest,
                bytes: await read(),
            })),
        );
        await store.write(BuildObject.files(written));
        for (const { digest, bytes } of written) {
            sizes.set(digest, bytes.byteLength);
        }

        // attach them to the first image
        const directory = await BuildBundle.directory(this, store.environment.crypto);
        const attached = listed.map(({ path, digest }) => ({
            path: `${directory}${path}`,
            digest,
            size: present(sizes.get(digest), `the size of '${digest}'`),
            mediaType: MediaType.of(path),
        }));
        await store.attach(present(this.images[0], "an image"), attached);
    }

    /** List the first images of the bundles below that a store lacks, with their packages. */
    async missing(
        store: BuildStore,
    ): Promise<{ readonly packageId: PackageId; readonly image: Digest }[]> {
        // list the packages of the forms attached below the bundle, in any format it was linked at
        const attachments = await store.attachments(present(this.images[0], "an image"));
        const packages = new Map(
            attachments.flatMap((file) => {
                const groups = BELOW_FORM.exec(file.path)?.groups;

                return groups === undefined ? [] : [[file.digest, groups["packageId"]] as const];
            }),
        );

        // take each stored bundle below whose image the store lacks with its form attached
        const missing = [];
        for (const bundle of this.stack().slice(1)) {
            const image = present(bundle.images[0], "an image");
            const isLacking =
                !store.layer.hasBundle(bundle.digest) &&
                !(await store.attachments(image)).some(
                    (file) => file.digest === bundle.digest && ATTACHED_FORM.test(file.path),
                );
            if (isLacking) {
                const packageId = packages.get(bundle.digest);
                missing.push({
                    packageId: PackageId.parse(
                        present(packageId, `the package of '${bundle.digest}'`),
                    ),
                    image,
                });
            }
        }

        return missing;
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
            ? new TextEncoder().encode(canonicalize(BuildBundle.#form(this)))
            : await this.#blob(digest);
    }

    /** Key digested chunks by their digests. */
    static chunked(digested: ReadonlyMap<string, DigestedChunk>): BuildBundleContent["chunks"] {
        return new Map([...digested.values()].map(({ digest, ...chunk }) => [digest, chunk]));
    }

    /** Collect the lower bundles' exports. */
    static exported(
        below: readonly BuildBundle[],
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
                    const isStatic =
                        imported.type === "static" || imported.type === "reexport-star";
                    const load = isStatic ? "static" : "dynamic";
                    if (target !== undefined) {
                        spans.push({
                            start: imported.start,
                            end: imported.end,
                            isQuoted,
                            load,
                            target,
                        });
                    }
                }

                // find the own chunks its URLs load
                for (const loaded of code.matchAll(FILE_URL)) {
                    const literal = present(loaded.groups?.["path"], "the URL's path");
                    const path = join(file.fileName, literal);
                    const start = loaded.index + "new URL(".length;
                    if (own.has(path)) {
                        const end = start + literal.length + 2;
                        spans.push({ start, end, isQuoted: true, load: "url", target: { path } });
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
            const targetOf = (span: Span) =>
                "path" in span.target
                    ? present(digests.get(span.target.path), "the imported chunk's digest")
                    : span.target.digest;
            const code = rewrite(each.code, each.spans, (span) =>
                JSON.stringify(`./${targetOf(span)}.js`),
            );

            // record the chunks it imports, statically and dynamically, once each
            const imported = (load: Span["load"]) => [
                ...new Set(each.spans.filter((span) => span.load === load).map(targetOf)),
            ];
            const comment =
                each.file.map === undefined ? "" : `//# sourceMappingURL=${digest}.js.map\n`;
            digested.set(each.file.fileName, {
                digest,
                code: `${code}${comment}`,
                map: each.file.map,
                imports: imported("static"),
                dynamicImports: imported("dynamic"),
            });
        }

        return digested;
    }

    /** Make the stored form of a bundle's fields. */
    static #form(bundle: Pick<BuildBundle, BundleField>): BuildBundleForm {
        return {
            format: BUNDLE_FORMAT.tag,
            runtime: bundle.runtime,
            images: [...bundle.images],
            below: bundle.below.map((each) => each.digest),
            chunks: Object.fromEntries(
                [...bundle.chunks].map(([digest, each]) => [
                    digest,
                    {
                        code: each.code,
                        map: each.map ?? null,
                        imports: [...each.imports],
                        dynamicImports: [...each.dynamicImports],
                    },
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

/** A chunk: its code and source map, as text or blobs, and the chunks it imports. */
export interface Chunk<Value extends string> {
    /** Its code, importing chunks by digest. */
    readonly code: Value;
    /** Its source map, absent for an empty chunk. */
    readonly map: Value | undefined;
    /** The chunks it imports statically, here or below. */
    readonly imports: readonly Digest[];
    /** The chunks it imports dynamically, here or below. */
    readonly dynamicImports: readonly Digest[];
}

/** A chunk's code and source map as text. */
export type ChunkContent = Chunk<string>;

/** A chunk's code and source map as blobs. */
export type ChunkBlobs = Chunk<Digest>;

/** A chunk with its digest, before the link keys it. */
export interface DigestedChunk extends ChunkContent {
    /** The digest. */
    readonly digest: Digest;
}

/** An import span in a chunk. */
interface Span {
    /** Where the specifier starts. */
    readonly start: number;
    /** Where the specifier ends. */
    readonly end: number;
    /** Whether the span includes its quotes. */
    readonly isQuoted: boolean;
    /** How the chunk loads its target: a static or dynamic import, or a file URL. */
    readonly load: "static" | "dynamic" | "url";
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

/** Resolve a relative import. */
function join(fileName: string, specifier: string): string {
    return new URL(specifier, `${CHUNK_BASE}${fileName}`).pathname.slice(1);
}
