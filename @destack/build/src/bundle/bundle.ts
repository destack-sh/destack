import { OriginPath, PackageId, PackageRole } from "@destack/package";
import { MediaType, type PackageFile } from "@destack/package/file";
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
    nth,
    present,
    schema,
} from "@destack/schema";
import { BuildError } from "../error/index.ts";
import { BuildObject } from "../store/object.ts";
import type { RemoteBuildStore } from "../store/remote.ts";
import type { BuildStore } from "../store/store.ts";

/** The file name of a chunk or its source map. */
const CHUNK_FILE = /^(?<digest>[0-9a-f]{64})\.js(?<map>\.map)?$/u;

/** The format of a bundle's manifest, raised when its shape changes. */
export const BUNDLE_FORMAT = new Format("@destack/build", "bundle", { current: 1, oldest: 1 });

/** The cache key of linked bundles, raised when linking or Rolldown changes what a link writes. */
export const LINK_CACHE_KEY = 15;

/** The runtimes whose code links into bundles. */
export const BUNDLE_RUNTIMES = ["browser", "workerd"] as const;

/** The directory of a bundle's assets that origins publish by name below their asset path. */
const PUBLISHED_DIRECTORY = "published";

/** The URL of the published assets relative to a chunk, as origins serve both below their root. */
export const PUBLISHED_URL = `../${OriginPath.asset.slice(OriginPath.root.length + 1)}/`;

/** The name of a whole-module import. */
export const WHOLE_MODULE = "*";

/** The directory of attached bundles. */
const BUNDLES_DIRECTORY = "bundle/";

/** The directory of the bundles this code links. */
const BUNDLE_DIRECTORY = `${BUNDLES_DIRECTORY}${String(LINK_CACHE_KEY)}/`;

/** The manifest's file name in a bundle directory. */
const MANIFEST_FILE = "manifest.json";

/** The directory of a bundle's dependency manifests, each under the package of its first image. */
export const DEPENDENCIES_DIRECTORY = "dependencies/";

/** The base URL of chunk imports. */
const CHUNK_BASE = "file:///";

/** The path of an attached bundle's manifest at any link cache key. */
const ATTACHED_MANIFEST = new RegExp(
    `^${BUNDLES_DIRECTORY}(?:0|[1-9]\\d*)/[0-9a-f]{64}/manifest\\.json$`,
    "u",
);

/** The path of an attached dependency manifest at any link cache key, under its package. */
const DEPENDENCY_MANIFEST = new RegExp(
    `^${BUNDLES_DIRECTORY}(?:0|[1-9]\\d*)/[0-9a-f]{64}/${DEPENDENCIES_DIRECTORY}(?<packageId>[^/]+)/[0-9a-f]{64}\\.json$`,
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

/** A bundle's manifest. */
export const BuildBundleManifest = schema.object({
    /** The manifest's format. */
    format: BUNDLE_FORMAT.field(),
    /** The runtime of its code. */
    runtime: schema.enum(BUNDLE_RUNTIMES),
    /** The images it links. */
    images: schema.array(Digest).min(1),
    /** The bundles it imports from. */
    dependencies: schema.array(Digest),
    /** The blobs of each chunk's code and source map, and the chunks it imports. */
    chunks: schema.record(
        Digest,
        schema.object({
            code: Digest,
            map: Digest.nullable(),
            imports: schema.array(Digest),
            dynamicImports: schema.array(Digest),
            assets: schema.array(schema.string()),
        }),
    ),
    /** The exports. */
    exports: schema.record(
        schema.string(),
        entry.extend({
            stylesheets: schema.array(schema.string()),
            assets: schema.array(schema.string()),
        }),
    ),
    /** Each import of a specifier from a dependency. */
    imports: schema.record(schema.string(), entry),
    /** The blob of each asset, by path. */
    assets: schema.record(schema.string(), Digest),
});

/** A bundle's manifest. */
export type BuildBundleManifest = schema.Infer<typeof BuildBundleManifest>;

/** A runtime whose code links into bundles. */
export type BuildBundleRuntime = (typeof BUNDLE_RUNTIMES)[number];

/** The content of a bundle a link makes: its chunks' code and maps, and its assets' bytes. */
export interface BuildBundleContent {
    /** The runtime of its code. */
    readonly runtime: BuildBundleRuntime;
    /** The images it links. */
    readonly images: readonly Digest[];
    /** The bundles its imports resolve to. */
    readonly dependencies: readonly BuildBundle[];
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
type BundleField =
    | "runtime"
    | "images"
    | "dependencies"
    | "chunks"
    | "exports"
    | "imports"
    | "assets";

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
    /** The digest of its manifest. */
    readonly digest: Digest;
    /** The runtime of its code. */
    readonly runtime: BuildBundleRuntime;
    /** The images it links. */
    readonly images: readonly Digest[];
    /** The bundles its imports resolve to. */
    readonly dependencies: readonly BuildBundle[];
    /** The blobs of each chunk's code and source map, and its imported chunks, by digest. */
    readonly chunks: ReadonlyMap<Digest, ChunkBlobs>;
    /** The exports by key. */
    readonly exports: ReadonlyMap<
        string,
        {
            readonly chunk: Digest;
            readonly names: readonly string[];
            readonly stylesheets: readonly string[];
            readonly assets: readonly string[];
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

    /** Make a bundle of its digest, its manifest, where its blobs lie and its dependencies. */
    private constructor(
        digest: Digest,
        manifest: BuildBundleManifest,
        blobs: BundleBlobs,
        dependencies: readonly BuildBundle[],
    ) {
        // refuse dependencies other than the manifest's
        const digests = dependencies.map((each) => each.digest);
        if (digests.join() !== manifest.dependencies.join()) {
            throw BuildError.of(
                "LINK_INVALID",
                `bundle '${digest}' is invalid: the manifest lists dependencies '${manifest.dependencies.join("', '")}', not '${digests.join("', '")}'`,
            );
        }

        // name each chunk by one string, as parsing copies a digest per mention
        const keys = new Map<string, Digest>();
        for (const bundle of dependencies.flatMap((each) => each.stack())) {
            for (const chunk of bundle.chunks.keys()) {
                keys.set(chunk, chunk);
            }
        }
        for (const chunk of Object.keys(manifest.chunks)) {
            keys.set(chunk, Digest.parse(chunk));
        }
        const key = (chunk: Digest) =>
            present(keys.get(chunk), `chunk '${chunk}' of bundle '${digest}'`);

        // take the manifest's fields as maps
        this.digest = digest;
        this.runtime = manifest.runtime;
        this.images = manifest.images;
        this.dependencies = dependencies;
        this.chunks = new Map(
            Object.entries(manifest.chunks).map(([chunk, each]) => [
                key(Digest.parse(chunk)),
                {
                    code: each.code,
                    map: each.map ?? undefined,
                    imports: each.imports.map(key),
                    dynamicImports: each.dynamicImports.map(key),
                    assets: each.assets,
                },
            ]),
        );
        this.exports = new Map(
            Object.entries(manifest.exports).map(([name, each]) => [
                name,
                { ...each, chunk: key(each.chunk) },
            ]),
        );
        this.imports = new Map(
            Object.entries(manifest.imports).map(([name, each]) => [
                name,
                { ...each, chunk: key(each.chunk) },
            ]),
        );
        this.assets = new Map(Object.entries(manifest.assets));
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

        // digest the manifest over the blobs
        const manifest = BuildBundle.#manifest({ ...content, chunks, assets });
        const digest = await Digest.json(manifest, crypto);

        return new BuildBundle(digest, manifest, { kind: "linked", bytes }, content.dependencies);
    }

    /** Read a bundle's attachment directory. */
    static async directory(
        fields: Pick<BuildBundle, "runtime" | "images" | "dependencies">,
        crypto: DigestCrypto,
    ): Promise<string> {
        // digest the fields, the dependencies by their digests
        const { runtime, images } = fields;
        const dependencies = fields.dependencies.map((each) => each.digest);
        const digest = await Digest.json(
            { cacheKey: LINK_CACHE_KEY, runtime, images, dependencies },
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

    /** Read the address of a bundle path below a base, a published asset below the asset path. */
    static pathname(path: string, base: string): string {
        const published = BuildBundle.published("");

        return path.startsWith(published)
            ? `${base}${OriginPath.asset}/${path.slice(published.length)}`
            : `${base}${OriginPath.chunk}/${path}`;
    }

    /** Read the export key of a package file. */
    static path(name: string, path: string): string {
        return `${name}/${path}`;
    }

    /** Find the bundle of some images for a runtime. */
    static async find(
        fields: Pick<BuildBundle, "runtime" | "images" | "dependencies">,
        store: BuildStore,
    ): Promise<BuildBundle | undefined> {
        // read the first image's bundle
        const { runtime, images } = fields;
        const dependencies = fields.dependencies.map((each) => each.digest);
        const directory = await BuildBundle.directory(fields, store.environment.crypto);
        const [first] = images;
        const attached = await store.attachment(
            present(first, "an image"),
            `${directory}${MANIFEST_FILE}`,
        );
        if (attached !== undefined) {
            return await BuildBundle.read(attached.digest, store);
        }

        // else take the layer's by its link
        const shipped = store.layer.bundles.find(
            (each) =>
                each.runtime === runtime &&
                each.images.join() === images.join() &&
                each.dependencies.join() === dependencies.join(),
        );

        return shipped === undefined ? undefined : await BuildBundle.read(shipped.digest, store);
    }

    /** Read the bundle a link key caches, bound to images and dependencies, absent on a miss. */
    static async cached(
        key: Digest,
        fields: Pick<BuildBundle, "images" | "dependencies">,
        store: BuildStore,
    ): Promise<BuildBundle | undefined> {
        // read the cached manifest
        const stored = await store.cache.get(key);
        if (stored === undefined) {
            return undefined;
        } else if (stored.kind !== "bundle") {
            throw BuildError.of(
                "LINK_INVALID",
                `link key '${key}' is invalid: it caches a ${stored.kind}, not a bundle`,
            );
        }

        // bind its manifest to the images and dependencies, over the same blobs
        const cached = await BuildBundle.read(stored.manifest, store);
        const { images, dependencies } = fields;
        const manifest = {
            ...BuildBundle.#manifest(cached),
            images: [...images],
            dependencies: dependencies.map((each) => each.digest),
        };
        const digest = await Digest.json(manifest, store.environment.crypto);

        return new BuildBundle(digest, manifest, cached.#blobs, dependencies);
    }

    /** List an image's bundles. */
    static async attached(image: Digest, store: BuildStore): Promise<BuildBundle[]> {
        const files = await store.attachments(image);
        const manifests = files.filter((file) => ATTACHED_MANIFEST.test(file.path));

        return await Promise.all(manifests.map((file) => BuildBundle.read(file.digest, store)));
    }

    /** Take the bundle runtimes among a machine's targets. */
    static runtimes(targets: readonly Runtime[]): BuildBundleRuntime[] {
        return BUNDLE_RUNTIMES.filter((runtime) => targets.includes(runtime));
    }

    /** Take the runtimes a layer bundles its platform for. */
    static bundled(layer: BuildLayer): BuildBundleRuntime[] {
        const platforms = layer.bundles.filter((bundle) => bundle.dependencies.length === 0);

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
            (bundle) => bundle.runtime === runtime && bundle.dependencies.length === 0,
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

    /** Read a bundle and its dependencies, a layered one once per layer. */
    static async read(digest: Digest, store: BuildStore): Promise<BuildBundle> {
        // take a layered bundle from the layer
        const { layer, environment } = store;
        if (layer.hasBundle(digest)) {
            return await BuildBundle.#layered(digest, layer, environment.crypto);
        }

        // read the manifest, refusing bytes of another digest
        const bytes = await store.bytes(digest);
        await BuildBundle.#verify(digest, bytes, digest, store.environment.crypto);
        const manifest = BuildBundle.#parse(digest, bytes);
        const dependencies = await Promise.all(
            manifest.dependencies.map((each) => BuildBundle.read(each, store)),
        );

        return new BuildBundle(digest, manifest, { kind: "stored", store }, dependencies);
    }

    /** Read a layered bundle once per layer. */
    static #layered(digest: Digest, layer: BuildLayer, crypto: DigestCrypto): Promise<BuildBundle> {
        const context = { digest, layer, crypto };

        return present(
            layer.derive(digest, BuildBundle.#derive, context),
            `the layered bundle ${digest}`,
        );
    }

    /** Derive a layered bundle from its manifest's bytes, refusing bytes of another digest. */
    static readonly #derive = async (
        bytes: Uint8Array<ArrayBuffer>,
        context: {
            readonly digest: Digest;
            readonly layer: BuildLayer;
            readonly crypto: DigestCrypto;
        },
    ): Promise<BuildBundle> => {
        // verify the manifest's bytes, then parse it
        const { digest, layer, crypto } = context;
        await BuildBundle.#verify(digest, bytes, digest, crypto);
        const manifest = BuildBundle.#parse(digest, bytes);
        const dependencies = await Promise.all(
            manifest.dependencies.map((each) => BuildBundle.#layered(each, layer, crypto)),
        );

        return new BuildBundle(digest, manifest, { kind: "layered", layer, crypto }, dependencies);
    };

    /** Parse a bundle's manifest, refusing another format with each issue's path and message. */
    static #parse(digest: Digest, bytes: Uint8Array<ArrayBuffer>): BuildBundleManifest {
        // parse the manifest
        const parsed = BuildBundleManifest.safeParse(JSON.parse(new TextDecoder().decode(bytes)));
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
            dependencies: this.dependencies,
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

    /** Read a page's head below a base: its entry, preloads and stylesheets at their addresses. */
    head(
        key: string,
        base: string,
    ): {
        readonly script: string;
        readonly preloads: readonly string[];
        readonly stylesheets: readonly string[];
    } {
        // read the export's chunk and the chunks it imports statically
        const exported = present(this.exports.get(key), `export '${key}' of '${this.digest}'`);
        const reached = this.#imported(exported.chunk, "static");
        const chunk = (digest: Digest) => BuildBundle.pathname(`${digest}.js`, base);

        return {
            script: chunk(exported.chunk),
            preloads: [...reached.keys()]
                .filter((digest) => digest !== exported.chunk)
                .map((digest) => chunk(digest)),
            stylesheets: exported.stylesheets.map((path) => BuildBundle.pathname(path, base)),
        };
    }

    /** List the files an export loads: its chunks and their assets, its stylesheets and assets. */
    loads(key: string): string[] {
        const exported = present(this.exports.get(key), `export '${key}' of '${this.digest}'`);
        const chunks = [...this.#imported(exported.chunk, "all")].flatMap(([digest, bundle]) => [
            `${digest}.js`,
            ...present(bundle.chunks.get(digest), `chunk '${digest}'`).assets,
        ]);

        return [...new Set([...chunks, ...exported.stylesheets, ...exported.assets])];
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

    /** List the bundle and all its dependencies, once each. */
    stack(): BuildBundle[] {
        const stack = new Map<Digest, BuildBundle>([[this.digest, this]]);
        for (const [, bundle] of stack) {
            for (const each of bundle.dependencies) {
                stack.set(each.digest, each);
            }
        }

        return [...stack.values()];
    }

    /** List a chunk and the chunks it imports, each with its bundle. */
    #imported(chunk: Digest, imports: "static" | "all"): Map<Digest, BuildBundle> {
        // find a chunk in this bundle or a dependency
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
            manifest: this.digest,
            blobs: [...this.chunks.values()]
                .flatMap((chunk) =>
                    chunk.map === undefined ? [chunk.code] : [chunk.code, chunk.map],
                )
                .concat([...this.assets.values()]),
        });
    }

    /** Store the files the store lacks, then attach them and the dependency manifests. */
    async attach(store: BuildStore): Promise<PackageFile[]> {
        // find the package of each dependency, from its first image
        const dependencies = this.stack().slice(1);
        const packages = await Promise.all(dependencies.map((each) => each.#package(store)));

        // list its files and each dependency's manifest under its package
        const listed = [
            ...this.files().map((file) => ({ ...file, read: () => this.#bytes(file.digest) })),
            ...dependencies.map((each, index) => ({
                path: `${DEPENDENCIES_DIRECTORY}${nth(packages, index)}/${each.digest}.json`,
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

        return attached;
    }

    /** Push the bundle to a remote store, attached to its first image. */
    async push(remote: Pick<RemoteBuildStore, "attach">, store: BuildStore): Promise<void> {
        const files = await this.attach(store);
        await remote.attach(store, present(this.images[0], "an image"), files);
    }

    /** List the dependency bundles a store lacks, with their first images and packages. */
    async missing(store: BuildStore): Promise<
        {
            readonly packageId: PackageId;
            readonly image: Digest;
            readonly bundle: BuildBundle;
        }[]
    > {
        // list the packages of the attached dependency manifests
        const attachments = await store.attachments(present(this.images[0], "an image"));
        const packages = new Map(
            attachments.flatMap((file) => {
                const groups = DEPENDENCY_MANIFEST.exec(file.path)?.groups;

                return groups === undefined ? [] : [[file.digest, groups["packageId"]] as const];
            }),
        );

        // take each stored dependency whose image the store lacks
        const missing = [];
        for (const bundle of this.stack().slice(1)) {
            const image = present(bundle.images[0], "an image");
            const isLacking =
                !store.layer.hasBundle(bundle.digest) &&
                !(await store.attachments(image)).some(
                    (file) => file.digest === bundle.digest && ATTACHED_MANIFEST.test(file.path),
                );
            if (isLacking) {
                const packageId = packages.get(bundle.digest);
                missing.push({
                    packageId: PackageId.parse(
                        present(packageId, `the package of '${bundle.digest}'`),
                    ),
                    image,
                    bundle,
                });
            }
        }

        return missing;
    }

    /** Pull the files a store lacks from a source, then attach them to the first image. */
    async pull(source: Pick<BuildStore, "read">, store: BuildStore): Promise<void> {
        // read the files the store lacks, by the digests the manifest lists
        const digests = this.files().map((file) => file.digest);
        const sizes = await store.sizes(digests);
        const lacking = [...new Set(digests.filter((digest) => !sizes.has(digest)))];
        await store.write(
            source.read(lacking.map((digest) => ({ kind: "file", digest }) as const)),
        );

        // attach them as a link does
        await this.attach(store);
    }

    /** List the files by path and digest: the manifest, each chunk's code and map, each asset. */
    files(): { readonly path: string; readonly digest: Digest }[] {
        return [
            { path: MANIFEST_FILE, digest: this.digest },
            ...[...this.chunks].flatMap(([digest, chunk]) => [
                { path: `${digest}.js`, digest: chunk.code },
                ...(chunk.map === undefined
                    ? []
                    : [{ path: `${digest}.js.map`, digest: chunk.map }]),
            ]),
            ...[...this.assets].map(([path, digest]) => ({ path, digest })),
        ];
    }

    /** Read a file's bytes by its digest: the manifest's canonical bytes, else a blob. */
    async #bytes(digest: Digest): Promise<Uint8Array<ArrayBuffer>> {
        return digest === this.digest
            ? new TextEncoder().encode(canonicalize(BuildBundle.#manifest(this)))
            : await this.#blob(digest);
    }

    /** Key digested chunks by their digests. */
    static chunked(digested: ReadonlyMap<string, DigestedChunk>): BuildBundleContent["chunks"] {
        return new Map([...digested.values()].map(({ digest, ...chunk }) => [digest, chunk]));
    }

    /** Collect the lower bundles' exports. */
    static exported(
        dependencies: readonly BuildBundle[],
    ): Map<string, { readonly chunk: Digest; readonly names: readonly string[] }> {
        const exported = new Map<
            string,
            { readonly chunk: Digest; readonly names: readonly string[] }
        >();
        for (const bundle of dependencies) {
            for (const [specifier, each] of bundle.exports) {
                if (exported.has(specifier)) {
                    throw BuildError.of(
                        "LINK_INVALID",
                        `import '${specifier}' is invalid: two dependencies export the specifier`,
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
                `bundle of image '${image}' is invalid: the dependencies do not export '${specifier}'`,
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

                // find the own chunks its URLs load, and the files, a published asset by its name
                const assets: string[] = [];
                for (const loaded of code.matchAll(FILE_URL)) {
                    const literal = present(loaded.groups?.["path"], "the URL's path");
                    const path = join(file.fileName, literal);
                    const start = loaded.index + "new URL(".length;
                    if (own.has(path)) {
                        const end = start + literal.length + 2;
                        spans.push({ start, end, isQuoted: true, load: "url", target: { path } });
                    } else if (literal.startsWith(PUBLISHED_URL)) {
                        assets.push(BuildBundle.published(literal.slice(PUBLISHED_URL.length)));
                    } else {
                        assets.push(path);
                    }
                }

                // digest the code without own imports
                const written = rewrite(code, spans, (span) =>
                    "path" in span.target
                        ? CHUNK_PLACEHOLDER
                        : JSON.stringify(`./${span.target.digest}.js`),
                );

                return { file, code, spans, assets, digest: await Digest.of(written, crypto) };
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
                assets: [...new Set(each.assets)].toSorted(),
            });
        }

        return digested;
    }

    /** Make the manifest of a bundle's fields. */
    static #manifest(bundle: Pick<BuildBundle, BundleField>): BuildBundleManifest {
        return {
            format: BUNDLE_FORMAT.tag,
            runtime: bundle.runtime,
            images: [...bundle.images],
            dependencies: bundle.dependencies.map((each) => each.digest),
            chunks: Object.fromEntries(
                [...bundle.chunks].map(([digest, each]) => [
                    digest,
                    {
                        code: each.code,
                        map: each.map ?? null,
                        imports: [...each.imports],
                        dynamicImports: [...each.dynamicImports],
                        assets: [...each.assets],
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
                        assets: [...each.assets],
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
    /** The chunks it imports statically, here or in a dependency. */
    readonly imports: readonly Digest[];
    /** The chunks it imports dynamically, here or in a dependency. */
    readonly dynamicImports: readonly Digest[];
    /** The bundle paths of the files its code loads by URL: copied files and published assets. */
    readonly assets: readonly string[];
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
