import { Catalog, type LocaleTag } from "@destack/locale";
import { OriginPath, PackageId, PackageModule, PackageRole } from "@destack/package";
import { MediaType } from "@destack/package/file";
import type { Runtime } from "@destack/package/runtime";
import {
    BUNDLE_LINKAGES,
    BuildImage,
    type BuildLayer,
    BuildManifest,
    type BuildReader,
    parseImports,
    CATALOG_DIRECTORY,
} from "@destack/package/manifest";
import { canonicalize, Digest, type DigestCrypto, Format, present, schema } from "@destack/schema";
import { BuildError } from "../error/index.ts";
import { BuildObject } from "../store/object.ts";
import { BuildOrigin } from "../store/origin.ts";
import type { BuildStore } from "../store/store.ts";

/** The file name of a chunk. */
const CHUNK_FILE = /^(?<digest>[0-9a-f]{64})\.js$/u;

/** The format of a bundle's manifest, raised when its shape changes. */
export const BUNDLE_FORMAT = new Format("@destack/build", "bundle", { current: 6, oldest: 5 });

/** The cache key of linked bundles, raised when linking or Rolldown changes what a link writes. */
export const LINK_CACHE_KEY = 40;

/** A pure re-export facade chunk with no top-level state, safe to inline into a host module. */
const REEXPORT_FACADE =
    /^(?:export\s*(?:\*|\{[^}]*\})\s*from\s*["']\.\/[0-9a-f]{64}\.js["'];?\s*)+$/u;

/** A chunk that only exports the names of one other chunk. */
const NAMED_FACADE =
    /^export\s*\{(?<names>[^}]*)\}\s*from\s*["']\.\/(?<target>[0-9a-f]{64})\.js["'];?\s*$/u;

/** A static import of names from a module of the host. */
const STATIC_HOST_IMPORT =
    /\bimport\s*\{(?<names>[^}]*)\}\s*from\s*["']\.\/host\/(?<specifier>[^"']+)\.js["']/gu;

/** The runtimes whose code links into bundles. */
export const BUNDLE_RUNTIMES = ["browser"] as const;

/** The directory of a bundle's assets that origins publish by name below their asset path. */
const PUBLISHED_DIRECTORY = "published";

/** The directory of the host's chunks beside a bound bundle's. */
const CHUNK_DIRECTORY = `${OriginPath.chunk.slice(OriginPath.root.length + 1)}/`;

/** The URL of the published assets relative to a chunk, as origins serve both below their root. */
export const PUBLISHED_URL = `../${OriginPath.asset.slice(OriginPath.root.length + 1)}/`;

/** The name of a whole-module import. */
export const WHOLE_MODULE = "*";

/** The directory of attached bundles. */
const BUNDLES_DIRECTORY = "bundle/";

/** The manifest's file name in a bundle directory. */
const MANIFEST_FILE = "manifest.json";

/** The directory of the host modules, which re-export a host's exports by specifier. */
const HOST_DIRECTORY = "host/";

/** The path of a bound bundle's file, below its image and its host's digest. */
const BUNDLE_FILE = new RegExp(
    `^${RegExp.escape(OriginPath.bundle)}\\.(?<image>[0-9a-f]{64})\\.(?<host>[0-9a-f]{64})/(?<path>.+)$`,
    "u",
);

/** The base URL of chunk imports. */
const CHUNK_BASE = "file:///";

/** The path prefix of a keyed bundle directory at any link cache key. */
const KEYED_BUNDLE = new RegExp(`^${BUNDLES_DIRECTORY}(?:0|[1-9]\\d*)/[0-9a-f]{64}/`, "u");

/** The path of an attached bundle's manifest at any link cache key. */
const ATTACHED_MANIFEST = new RegExp(
    `^${BUNDLES_DIRECTORY}(?<key>0|[1-9]\\d*)/[0-9a-f]{64}/manifest\\.json$`,
    "u",
);

/** The placeholder for an own-chunk import while digesting. */
const CHUNK_PLACEHOLDER = '"\0chunk"';

/** The URL of a file beside a chunk, as Rolldown writes an emitted file's. */
const FILE_URL = /new URL\((?<quote>["'`])(?<path>[^"'`\\]+)\k<quote>,\s*import\.meta\.url\)/gu;

/** The chunk an entry chunk only exports the names of. */
const facade = schema.object({
    /** The chunk. */
    target: Digest,
    /** The chunk's name of each export. */
    names: schema.record(schema.string(), schema.string()),
});

/** A bundle's export. */
const entry = schema.object({
    /** The entry chunk's digest. */
    chunk: Digest,
    /** The names. */
    names: schema.array(schema.string()),
    /** The chunk it only exports the names of, absent for a chunk with code. */
    facade: facade.exactOptional(),
});

/** A bundle's manifest. */
export const BuildBundleManifest = schema.object({
    /** The manifest's format. */
    format: BUNDLE_FORMAT.field(),
    /** The runtime of its code. */
    runtime: schema.enum(BUNDLE_RUNTIMES),
    /** How it links the engine. */
    linkage: schema.enum(BUNDLE_LINKAGES),
    /** The images it links. */
    images: schema.array(Digest).min(1),
    /** The blobs of each chunk's code, and the chunks it imports. */
    chunks: schema.record(
        Digest,
        schema.object({
            code: Digest,
            imports: schema.array(Digest),
            dynamicImports: schema.array(Digest),
            hostImports: schema.array(schema.string()).exactOptional(),
            dynamicHostImports: schema.array(schema.string()).exactOptional(),
            packages: schema.array(PackageId).exactOptional(),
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
    /** The names it imports from its host, by specifier. */
    imports: schema.record(schema.string(), schema.array(schema.string())),
    /** The blob of each asset, by path. */
    assets: schema.record(schema.string(), Digest),
});

/** A bundle's manifest. */
export type BuildBundleManifest = schema.Infer<typeof BuildBundleManifest>;

/** An export of a bundle: its entry chunk, stylesheets and assets. */
export type BundleExport = BuildBundleManifest["exports"][string];

/** A runtime whose code links into bundles. */
export type BuildBundleRuntime = (typeof BUNDLE_RUNTIMES)[number];

/** How a bundle links the engine. */
export type BuildBundleLinkage = (typeof BUNDLE_LINKAGES)[number];

/** The content of a bundle a link makes: its chunks' code and maps, and its assets' bytes. */
export interface BuildBundleContent {
    /** The runtime of its code. */
    readonly runtime: BuildBundleRuntime;
    /** How it links the engine. */
    readonly linkage: BuildBundleLinkage;
    /** The images it links. */
    readonly images: readonly Digest[];
    /** The chunks' code, source maps and imported chunks by digest. */
    readonly chunks: ReadonlyMap<Digest, ChunkContent>;
    /** The exports by key. */
    readonly exports: BuildBundle["exports"];
    /** The names it imports from its host, by specifier. */
    readonly imports: BuildBundle["imports"];
    /** The assets' bytes by path. */
    readonly assets: ReadonlyMap<string, Uint8Array<ArrayBuffer>>;
}

/** The fields of a bundle its digest covers. */
type BundleField = "runtime" | "linkage" | "images" | "chunks" | "exports" | "imports" | "assets";

/** What a bundle's manifest lists, which bundles over the same blobs share. */
type BundleFields = Pick<BuildBundle, BundleField>;

/** The fields that identify a link. */
type LinkField = "runtime" | "linkage" | "images";

/** What identifies a link for cache lookup and attachment. */
type LinkIdentity = Pick<BuildBundle, LinkField> & {
    /** The page entry specifiers that narrow browser chunk splits. */
    readonly pageEntries?: ReadonlySet<string> | undefined;
};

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

/** Where a file of a bound bundle lies. */
export interface BundleLocation {
    /** The image the bundle links. */
    readonly image: Digest;
    /** The bundle it is bound to. */
    readonly host: Digest;
    /** The file's path in the bundle. */
    readonly path: string;
}

/** The linked code of some images for one runtime. */
export class BuildBundle {
    /** The digest of its manifest. */
    readonly digest: Digest;
    /** The runtime of its code. */
    readonly runtime: BuildBundleRuntime;
    /** How it links the engine. */
    readonly linkage: BuildBundleLinkage;
    /** The images it links. */
    readonly images: readonly Digest[];
    /** The bundle it is bound to, absent before binding. */
    readonly host: BuildBundle | undefined;
    /** The blobs of each chunk's code and source map, and its imported chunks, by digest. */
    readonly chunks: ReadonlyMap<Digest, ChunkBlobs>;
    /** The exports by key. */
    readonly exports: ReadonlyMap<string, BundleExport>;
    /** The names it imports from its host, by specifier. */
    readonly imports: ReadonlyMap<string, readonly string[]>;
    /** The blob of each asset, by path. */
    readonly assets: ReadonlyMap<string, Digest>;
    /** Where the blobs lie. */
    readonly #blobs: BundleBlobs;

    /** Make a bundle of its digest, its fields, where its blobs lie and its host. */
    private constructor(
        digest: Digest,
        fields: BundleFields,
        blobs: BundleBlobs,
        host: BuildBundle | undefined,
    ) {
        // take the fields as they are, which other bundles may share
        this.digest = digest;
        this.runtime = fields.runtime;
        this.linkage = fields.linkage;
        this.images = fields.images;
        this.host = host;
        this.chunks = fields.chunks;
        this.exports = fields.exports;
        this.imports = fields.imports;
        this.assets = fields.assets;
        this.#blobs = blobs;
    }

    /** Read a manifest's fields as maps. */
    static #fields(digest: Digest, manifest: BuildBundleManifest): BundleFields {
        // name each chunk by one string, as parsing copies a digest per mention
        const keys = new Map<string, Digest>(
            Object.keys(manifest.chunks).map((chunk) => [chunk, Digest.parse(chunk)]),
        );
        const key = (chunk: Digest) =>
            present(keys.get(chunk), `chunk '${chunk}' of bundle '${digest}'`);

        // take the chunks and exports by those names
        const chunks = new Map(
            Object.entries(manifest.chunks).map(([chunk, each]) => [
                key(Digest.parse(chunk)),
                {
                    code: each.code,
                    imports: each.imports.map(key),
                    dynamicImports: each.dynamicImports.map(key),
                    hostImports: each.hostImports,
                    dynamicHostImports: each.dynamicHostImports,
                    packages: each.packages,
                    assets: each.assets,
                },
            ]),
        );
        const exports = new Map(
            Object.entries(manifest.exports).map(([name, each]) => [
                name,
                { ...each, chunk: key(each.chunk) },
            ]),
        );

        return {
            runtime: manifest.runtime,
            linkage: manifest.linkage,
            images: manifest.images,
            chunks,
            exports,
            imports: new Map(Object.entries(manifest.imports)),
            assets: new Map(Object.entries(manifest.assets)),
        };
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
            chunks.set(digest, { ...chunk, code });
        }
        const assets = new Map<string, Digest>();
        for (const [path, value] of content.assets) {
            assets.set(path, await blob(value));
        }

        // digest the manifest over the blobs
        const manifest = BuildBundle.#manifest({ ...content, chunks, assets });
        const digest = await Digest.json(manifest, crypto);
        const fields = BuildBundle.#fields(digest, manifest);

        return new BuildBundle(digest, fields, { kind: "linked", bytes }, undefined);
    }

    /** Read a link's cache key for direct lookup without attaching to an image. */
    static linkKey(
        fields: LinkIdentity,
        crypto: DigestCrypto,
        cacheKey = LINK_CACHE_KEY,
    ): Promise<Digest> {
        const { runtime, linkage, images, pageEntries } = fields;
        const pages =
            pageEntries === undefined || pageEntries.size === 0
                ? undefined
                : [...pageEntries].toSorted();

        return Digest.json(
            {
                cacheKey,
                runtime,
                linkage,
                images,
                ...(pages === undefined ? {} : { pageEntries: pages }),
            },
            crypto,
        );
    }

    /** Read a link's attachment directory at a link cache key. */
    static async directory(
        fields: Pick<BuildBundle, LinkField>,
        crypto: DigestCrypto,
        cacheKey = LINK_CACHE_KEY,
    ): Promise<string> {
        const digest = await BuildBundle.linkKey(fields, crypto, cacheKey);

        return `${BUNDLES_DIRECTORY}${String(cacheKey)}/${digest}/`;
    }

    /** Read the single-image dynamic bundle directories belonging to one image. */
    static async ownDirectories(image: Digest, crypto: DigestCrypto): Promise<readonly string[]> {
        return await Promise.all(
            BUNDLE_RUNTIMES.map((runtime) =>
                BuildBundle.directory({ runtime, linkage: "dynamic", images: [image] }, crypto),
            ),
        );
    }

    /** Report whether a link attaches to its image rather than living in the local build cache. */
    static #isAttached(fields: Pick<BuildBundle, LinkField>): boolean {
        return fields.linkage === "dynamic" && fields.images.length === 1;
    }

    /** Report whether an image is an app or a bridge with code for a runtime. */
    static isInstallable(root: BuildManifest, runtime: BuildBundleRuntime): boolean {
        return (
            PackageRole.isInstallable(root.role) && BuildManifest.outputs(root, runtime).length > 0
        );
    }

    /** Report whether an attachment path lies in a bundle. */
    static isPath(path: string): boolean {
        return path.startsWith(BUNDLES_DIRECTORY);
    }

    /** Report whether an attachment path is a bundle's manifest. */
    static isManifestPath(path: string): boolean {
        return ATTACHED_MANIFEST.test(path);
    }

    /** Report whether an attachment path lies in a keyed bundle directory. */
    static isKeyedPath(path: string): boolean {
        return KEYED_BUNDLE.test(path);
    }

    /** Report whether a bundle path is a host module. */
    static isHostModule(path: string): boolean {
        return path.startsWith(HOST_DIRECTORY);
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

    /** Read the bundle path of a package's catalog. */
    static catalog({ package: packageId, locale }: Pick<Catalog, "package" | "locale">): string {
        return `${CATALOG_DIRECTORY}/${packageId}/${locale}.json`;
    }

    /** Read the bundle path of the host module that re-exports a specifier. */
    static hostModule(specifier: string): string {
        const name = PackageModule.isSpecifier(specifier)
            ? PackageModule.file(PackageModule.id(specifier))
            : `${specifier}.js`;

        return `${HOST_DIRECTORY}${name}`;
    }

    /**
     * Read the address of a bundle path below a base, a published asset below the asset path.
     *
     * A bound bundle's files lie below its image and its host, so an address never changes.
     * Their directory lies beside the chunks, as both read assets by a relative address.
     */
    pathname(path: string, base: string): string {
        const published = BuildBundle.published("");
        if (path.startsWith(published)) {
            return `${base}${OriginPath.asset}/${path.slice(published.length)}`;
        } else if (this.host === undefined) {
            return `${base}${OriginPath.chunk}/${path}`;
        } else {
            const [image] = this.images;

            return `${base}${OriginPath.bundle}.${present(image, "the bound image")}.${this.host.digest}/${path}`;
        }
    }

    /** Read the image, host and path of a bound bundle's file, absent at any other address. */
    static locate(pathname: string): BundleLocation | undefined {
        const { image, host, path } = BUNDLE_FILE.exec(pathname)?.groups ?? {};

        return image === undefined || host === undefined || path === undefined
            ? undefined
            : { image: Digest.parse(image), host: Digest.parse(host), path };
    }

    /** Read the export key of a package file. */
    static path(name: string, path: string): string {
        return `${name}/${path}`;
    }

    /** Find a link a store attached or cached, or a layer ships, at this code's link cache key. */
    static async find(fields: LinkIdentity, store: BuildStore): Promise<BuildBundle | undefined> {
        // read an app image's attached bundle
        if (BuildBundle.#isAttached(fields)) {
            const directory = await BuildBundle.directory(fields, store.environment.crypto);
            const first = present(fields.images[0], "an image");
            const attached = await store.attachment(first, `${directory}${MANIFEST_FILE}`);
            if (attached !== undefined) {
                return await BuildBundle.read(attached.digest, store);
            }
        }
        // read a static or multi-image bundle from the local link cache
        else {
            const key = await BuildBundle.linkKey(fields, store.environment.crypto);
            const cached = await BuildBundle.cached(key, fields.images, store);
            if (cached !== undefined) {
                return cached;
            }
        }

        // skip shipped layer fallback when caller-supplied page entries narrow the split
        if (fields.pageEntries !== undefined && fields.pageEntries.size > 0) {
            return undefined;
        }

        // else take the layer's by its link
        const { runtime, linkage, images } = fields;
        const shipped = store.layer.bundles.find(
            (each) =>
                each.runtime === runtime &&
                each.linkage === linkage &&
                each.images.join() === images.join(),
        );

        return shipped === undefined ? undefined : await BuildBundle.read(shipped.digest, store);
    }

    /** Read the newest link of some images a store holds, by link cache key. */
    static async newest(
        fields: Pick<BuildBundle, LinkField>,
        store: BuildStore,
    ): Promise<BuildBundle> {
        // take this code's link first
        const found = await BuildBundle.find(fields, store);
        if (found !== undefined) {
            return found;
        }

        // else list the first image's bundles by cache key, newest first
        const first = present(fields.images[0], "an image");
        const keyed = (await store.attachments(first)).flatMap((file) => {
            const key = ATTACHED_MANIFEST.exec(file.path)?.groups?.["key"];

            return key === undefined ? [] : [{ key: Number(key), file }];
        });

        // take the newest whose directory is this link's
        for (const { key, file } of keyed.toSorted((left, right) => right.key - left.key)) {
            const directory = await BuildBundle.directory(fields, store.environment.crypto, key);
            if (file.path === `${directory}${MANIFEST_FILE}`) {
                return await BuildBundle.read(file.digest, store);
            }
        }

        // refuse an image with bundles of other links only
        if (keyed.length > 0) {
            throw BuildError.of(
                "BUNDLE_UNSUPPORTED",
                `bundle of image '${first}' for '${fields.runtime}' is not supported: its publisher linked it another way`,
            );
        }
        // refuse an image without bundles
        else {
            throw BuildError.of(
                "BUNDLE_NOT_FOUND",
                `bundle of image '${first}' for '${fields.runtime}' not found: its publisher attached none`,
            );
        }
    }

    /** Read the bundle a link key caches, bound to images, absent on a miss. */
    static async cached(
        key: Digest,
        images: readonly Digest[],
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

        // bind its manifest to the images, over the same blobs
        const cached = await BuildBundle.read(stored.manifest, store);
        const { runtime, linkage, chunks, exports, imports, assets } = cached;
        const fields = { runtime, linkage, images, chunks, exports, imports, assets };
        const digest = await Digest.json(BuildBundle.#manifest(fields), store.environment.crypto);

        return new BuildBundle(digest, fields, cached.#blobs, undefined);
    }

    /** Take the bundle runtimes among a machine's targets. */
    static runtimes(targets: readonly Runtime[]): BuildBundleRuntime[] {
        return BUNDLE_RUNTIMES.filter((runtime) => targets.includes(runtime));
    }

    /** Read the builds a runtime loads of an image: the root alone where a bundle links them. */
    static async loads(
        image: BuildImage,
        runtime: Runtime,
        read: (build: Digest) => Promise<BuildReader | undefined>,
    ): Promise<ReadonlySet<Digest>> {
        const isBundled = BuildBundle.runtimes([runtime]).length > 0;

        return isBundled
            ? new Set([image.root])
            : await BuildImage.loads(image, runtime, read, "export");
    }

    /** Take the runtimes a layer bundles its platform for. */
    static bundled(layer: BuildLayer): BuildBundleRuntime[] {
        const platforms = layer.bundles.filter((bundle) => bundle.linkage === "static");

        return BuildBundle.runtimes(platforms.map((bundle) => bundle.runtime));
    }

    /** Read a layer's platform bundle for a runtime, which the layer parses once. */
    static async platform(
        runtime: BuildBundleRuntime,
        layer: BuildLayer,
        crypto: DigestCrypto,
    ): Promise<BuildBundle> {
        // find the layer's static bundle by its link, parsing only it
        const platforms = layer.bundles.filter(
            (bundle) => bundle.runtime === runtime && bundle.linkage === "static",
        );
        const [platform] = platforms;
        if (platform === undefined || platforms.length > 1) {
            throw BuildError.of(
                "LINK_INVALID",
                `layer is invalid: it ships '${String(platforms.length)}' platform bundles for '${runtime}', not one`,
            );
        }

        return await BuildBundle.layered(platform.digest, layer, crypto);
    }

    /** Read a bundle, a layered one once per layer. */
    static async read(digest: Digest, store: BuildStore): Promise<BuildBundle> {
        // take a layered bundle from the layer
        const { layer, environment } = store;
        if (layer.hasBundle(digest)) {
            return await BuildBundle.layered(digest, layer, environment.crypto);
        }

        // read the manifest, refusing bytes of another digest
        const bytes = await store.bytes(digest);
        await BuildBundle.#verify(digest, bytes, digest, environment.crypto);

        return new BuildBundle(
            digest,
            BuildBundle.#fields(digest, BuildBundle.#parse(digest, bytes)),
            { kind: "stored", store },
            undefined,
        );
    }

    /** Read a bundle a layer ships or remembers, over that layer's own reads. */
    static async layered(
        digest: Digest,
        layer: BuildLayer,
        crypto: DigestCrypto,
    ): Promise<BuildBundle> {
        // take the fields, refusing bytes of another digest, which layers over the same files share
        const fields = await present(
            layer.derive(digest, "bundle", async (bytes) => {
                await BuildBundle.#verify(digest, bytes, digest, crypto);

                return BuildBundle.#fields(digest, BuildBundle.#parse(digest, bytes));
            }),
            `the layered bundle ${digest}`,
        );

        return new BuildBundle(digest, fields, { kind: "layered", layer, crypto }, undefined);
    }

    /** Parse a bundle's manifest, refusing another format with each issue's path and message. */
    static #parse(digest: Digest, bytes: Uint8Array<ArrayBuffer>): BuildBundleManifest {
        // refuse a manifest of another format
        const value = schema.unknown().parse(JSON.parse(new TextDecoder().decode(bytes)));
        const tagged = schema.looseObject({ format: schema.unknown() }).safeParse(value);
        const format = tagged.success ? tagged.data.format : undefined;
        if (BUNDLE_FORMAT.compare(format) !== "readable") {
            throw BuildError.of(
                "BUNDLE_UNSUPPORTED",
                `bundle '${digest}' is not supported: its format '${String(format)}' is outside '${BUNDLE_FORMAT.tag}'`,
            );
        }

        // parse the manifest
        const parsed = BuildBundleManifest.safeParse(value);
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

    /** Bind the imports to a host's exports, refusing a name the host does not export. */
    bind(host: BuildBundle): BuildBundle {
        // refuse a missing specifier or name
        for (const [specifier, names] of this.imports) {
            const exported = host.exports.get(specifier);
            const missing = names.filter(
                (name) => name !== WHOLE_MODULE && exported?.names.includes(name) !== true,
            );
            if (exported === undefined) {
                throw BuildError.of(
                    "BUNDLE_UNSUPPORTED",
                    `bundle '${this.digest}' is not supported: the host does not export '${specifier}'`,
                );
            } else if (missing.length > 0) {
                throw BuildError.of(
                    "BUNDLE_UNSUPPORTED",
                    `bundle '${this.digest}' is not supported: the host's '${specifier}' does not export '${missing.join("', '")}'`,
                );
            }
        }

        return new BuildBundle(this.digest, this, this.#blobs, host);
    }

    /** Report whether the bundle has a chunk, an asset or a module of its host at a path. */
    has(path: string): boolean {
        // answer a module of its host
        if (BuildBundle.isHostModule(path)) {
            return this.host?.specifier(path) !== undefined;
        }

        // answer an asset by its path
        const named = CHUNK_FILE.exec(path)?.groups;
        if (named === undefined) {
            return this.assets.has(path);
        }

        // answer a chunk
        return this.chunks.has(Digest.parse(named["digest"]));
    }

    /** Read a file by path, absent for a path outside the bundle. */
    file(path: string): Promise<Uint8Array<ArrayBuffer>> | undefined {
        // write a module of its host, whose chunks stand beside the bundle's directory
        if (BuildBundle.isHostModule(path)) {
            const { host } = this;
            const specifier = host?.specifier(path);
            const root = "../".repeat(path.split("/").length);

            return host === undefined || specifier === undefined
                ? undefined
                : host.module(specifier, `${root}${CHUNK_DIRECTORY}`);
        }

        // find the file's blob: an asset's, or a chunk's code
        const named = CHUNK_FILE.exec(path)?.groups;
        const chunk =
            named === undefined ? undefined : this.chunks.get(Digest.parse(named["digest"]));
        const blob = named === undefined ? this.assets.get(path) : chunk?.code;
        if (blob === undefined) {
            return undefined;
        }

        // import the host's chunks directly
        return chunk?.hostImports === undefined || chunk.hostImports.length === 0
            ? this.#blob(blob)
            : this.#blob(blob).then((bytes) => this.#relink(bytes));
    }

    /** Read the chunk that code only exports the names of, absent for any other code. */
    static facade(code: string): BundleExport["facade"] {
        const matched = NAMED_FACADE.exec(code)?.groups;

        return matched === undefined
            ? undefined
            : {
                  target: Digest.parse(matched["target"]),
                  names: Object.fromEntries(
                      BuildBundle.#names(matched["names"] ?? "").map(([name, alias]) => [
                          alias,
                          name,
                      ]),
                  ),
              };
    }

    /** Read the names of an import or export clause, each with its alias or itself. */
    static #names(clause: string): (readonly [name: string, alias: string])[] {
        return clause
            .split(",")
            .map((each) => each.trim())
            .filter((each) => each !== "")
            .map((each) => {
                const [name = each, alias = name] = each.split(/\s+as\s+/u);

                return [name, alias] as const;
            });
    }

    /** Import names from the host's chunks directly where an export only passes them on. */
    #relink(bytes: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> {
        const code = new TextDecoder().decode(bytes);
        const linked = code.replace(
            STATIC_HOST_IMPORT,
            (whole, clause: string, specifier: string) => {
                // leave an import of a module with code
                const passed = this.#facade(specifier);
                if (passed === undefined) {
                    return whole;
                }

                // import each name as the chunk exports it
                const names = BuildBundle.#names(clause).map(
                    ([name, alias]) =>
                        `${present(passed.names[name], `export '${name}'`)} as ${alias}`,
                );

                return `import{${names.join(",")}}from"../${CHUNK_DIRECTORY}${passed.target}.js"`;
            },
        );

        return new TextEncoder().encode(linked);
    }

    /** Read the chunk every import of a host export can read directly, absent for none. */
    #facade(specifier: string): BundleExport["facade"] {
        // require static imports of names alone
        const names = this.imports.get(specifier) ?? [WHOLE_MODULE];
        const isWhole = names.includes(WHOLE_MODULE) || names.includes("default");
        const isDynamic = [...this.chunks.values()].some(
            (chunk) => chunk.dynamicHostImports?.includes(specifier) === true,
        );

        return isWhole || isDynamic ? undefined : this.host?.exports.get(specifier)?.facade;
    }

    /** Find the export specifier whose host path matches a bundle path, absent for none. */
    specifier(path: string): string | undefined {
        return [...this.exports.keys()].find((each) => BuildBundle.hostModule(each) === path);
    }

    /** Write the module re-exporting an export from the directory of its chunks. */
    async module(specifier: string, directory: string): Promise<Uint8Array<ArrayBuffer>> {
        // inline a pure re-export facade so browsers skip the second-hop chunk request
        const exported = present(this.exports.get(specifier), `export '${specifier}'`);
        const encoder = new TextEncoder();
        const code = await this.code(exported.chunk);
        if (REEXPORT_FACADE.test(code)) {
            return encoder.encode(code.replaceAll(/(from\s*["'])\.\//gu, `$1${directory}`));
        }

        // otherwise re-export its chunk's names
        const from = JSON.stringify(`${directory}${exported.chunk}.js`);
        const isDefault = exported.names.includes("default");

        return encoder.encode(
            `export * from ${from};\n${isDefault ? `export { default } from ${from};\n` : ""}`,
        );
    }

    /** Read a chunk's code. */
    async code(chunk: Digest): Promise<string> {
        const blobs = present(this.chunks.get(chunk), `chunk '${chunk}' of '${this.digest}'`);

        return new TextDecoder().decode(await this.#blob(blobs.code));
    }

    /** Read the whole content: each chunk's code and each asset's bytes. */
    async content(): Promise<BuildBundleContent> {
        // read the chunks and the assets
        const decoder = new TextDecoder();
        const text = async (blob: Digest) => decoder.decode(await this.#blob(blob));
        const chunks = new Map<Digest, ChunkContent>();
        for (const [digest, blobs] of this.chunks) {
            chunks.set(digest, { ...blobs, code: await text(blobs.code) });
        }
        const assets = new Map<string, Uint8Array<ArrayBuffer>>();
        for (const [path, blob] of this.assets) {
            assets.set(path, await this.#blob(blob));
        }

        return {
            runtime: this.runtime,
            linkage: this.linkage,
            images: this.images,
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

        // read a stored one and verify it
        if (blobs.kind === "stored") {
            const bytes = await blobs.store.bytes(digest);
            await BuildBundle.#verify(this.digest, bytes, digest, blobs.store.environment.crypto);

            return bytes;
        }

        // read a layered one, verified once for every layer over the same files
        const { layer, crypto } = blobs;
        const bytes = await present(layer.read(digest), `blob '${digest}' of '${this.digest}'`);
        await layer.fileCache.derive({ digest, size: digest.length }, "verified", async () => {
            await BuildBundle.#verify(this.digest, bytes, digest, crypto);

            return true;
        });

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

    /**
     * Read a page's head below a base, which links what its entry loads.
     *
     * The preloads are the entry's static imports.
     * A start adds the modules the entry imports dynamically.
     */
    head(
        key: string,
        base: string,
        imports: "static" | "start",
    ): {
        readonly script: string;
        readonly preloads: readonly string[];
        readonly stylesheets: readonly string[];
        readonly imports?: Readonly<Record<string, string>>;
        readonly catalogs?: readonly { readonly locale: LocaleTag; readonly href: string }[];
    } {
        // read the export's chunk and the chunks and host modules it imports
        const exported = present(this.exports.get(key), `export '${key}' of '${this.digest}'`);
        const { chunks: reached } = this.#reach(exported.chunk, imports);
        const { host: allHost } = this.#reach(exported.chunk, "all");

        // map each host module the code still imports to its chunk
        const modules = [...allHost].filter((specifier) => this.#facade(specifier) === undefined);
        const mapped =
            modules.length === 0
                ? undefined
                : Object.fromEntries(
                      modules.map((specifier) => {
                          const target = present(
                              this.#host().exports.get(specifier),
                              `host export '${specifier}'`,
                          );

                          return [
                              this.pathname(BuildBundle.hostModule(specifier), base),
                              this.#host().pathname(`${target.chunk}.js`, base),
                          ] as const;
                      }),
                  );

        // address the catalogs of a static page, which has no context listing them
        const catalogs =
            imports === "static"
                ? this.catalogs(key).map((catalog) => ({
                      locale: catalog.locale,
                      href: `${base}/${BuildBundle.catalog(catalog)}`,
                  }))
                : [];

        return {
            script: this.pathname(`${exported.chunk}.js`, base),
            preloads: [...reached]
                .filter(([digest]) => digest !== exported.chunk)
                .map(([digest, bundle]) => bundle.pathname(`${digest}.js`, base)),
            stylesheets: [
                ...exported.stylesheets.map((path) => this.pathname(path, base)),
                ...this.#hostStylesheets(allHost).map((path) => this.#host().pathname(path, base)),
            ],
            ...(mapped === undefined ? {} : { imports: mapped }),
            ...(catalogs.length === 0 ? {} : { catalogs }),
        };
    }

    /** List the files an export loads: its chunks and their assets, its stylesheets and assets. */
    loads(key: string): string[] {
        // take the export's chunks with their assets, its stylesheets and assets
        const exported = present(this.exports.get(key), `export '${key}' of '${this.digest}'`);
        const { chunks: reached, host: reachedHost } = this.#reach(exported.chunk, "all");
        const chunks = [...reached].flatMap(([digest, bundle]) => [
            `${digest}.js`,
            ...present(bundle.chunks.get(digest), `chunk '${digest}'`).assets,
        ]);

        // add the host modules, and the stylesheets and assets of the exports they load
        const host = [...reachedHost].flatMap((specifier) => {
            const each = present(this.#host().exports.get(specifier), `host export '${specifier}'`);

            return [BuildBundle.hostModule(specifier), ...each.stylesheets, ...each.assets];
        });

        return [...new Set([...chunks, ...exported.stylesheets, ...exported.assets, ...host])];
    }

    /** List the addresses of the files of an export. */
    addresses(key: string, base: string): string[] {
        const bundles = this.stack();

        return this.loads(key).map((path) => {
            const holder = present(
                bundles.find((each) => each.has(path)),
                `file '${path}' of bundle '${this.digest}'`,
            );

            return holder.pathname(path, base);
        });
    }

    /** List the catalogs of the packages whose code an export loads. */
    catalogs(key: string): (Pick<Catalog, "package" | "locale"> & { readonly digest: Digest })[] {
        // take the packages of the chunks it reaches
        const exported = present(this.exports.get(key), `export '${key}' of '${this.digest}'`);
        const { chunks: reached } = this.#reach(exported.chunk, "all");
        const packages = new Set(
            [...reached].flatMap(([digest, bundle]) => bundle.chunks.get(digest)?.packages ?? []),
        );

        // list the catalogs the bundle and its host publish of them
        return this.stack().flatMap((bundle) =>
            [...bundle.assets].flatMap(([path, digest]) => {
                const { dependency, locale } = Catalog.at(path) ?? {};

                return dependency === undefined || locale === undefined || !packages.has(dependency)
                    ? []
                    : [{ package: dependency, locale, digest }];
            }),
        );
    }

    /** List the bundle and its host, once each. */
    stack(): BuildBundle[] {
        return this.host === undefined ? [this] : [this, this.host];
    }

    /** Read the host, refusing an unbound bundle that imports from one. */
    #host(): BuildBundle {
        return present(this.host, `the host of bundle '${this.digest}'`);
    }

    /** List the stylesheets of the host's exports reached by an export. */
    #hostStylesheets(specifiers: Iterable<string>): string[] {
        const stylesheets = [...specifiers].flatMap(
            (specifier) =>
                present(this.#host().exports.get(specifier), `host export '${specifier}'`)
                    .stylesheets,
        );

        return [...new Set(stylesheets)];
    }

    /** List a chunk, its reached chunks and host specifiers, the host's chunks after its own. */
    #reach(
        chunk: Digest,
        imports: "static" | "start" | "all",
    ): { readonly chunks: Map<Digest, BuildBundle>; readonly host: Set<string> } {
        // follow the recorded own imports and host imports once per chunk
        const reached = new Map<Digest, BuildBundle>([[chunk, this]]);
        const hostSpecifiers = new Set<string>();
        let hasRecordedHostImports = true;
        for (const [digest] of reached) {
            const recorded = present(this.chunks.get(digest), `chunk '${digest}'`);
            const isDynamic = imports === "all" || (imports === "start" && digest === chunk);
            const targets = isDynamic
                ? [...recorded.imports, ...recorded.dynamicImports]
                : recorded.imports;
            for (const target of targets) {
                reached.set(target, this);
            }
            if (recorded.hostImports === undefined) {
                hasRecordedHostImports = false;
            } else {
                const hosted = isDynamic
                    ? [...recorded.hostImports, ...(recorded.dynamicHostImports ?? [])]
                    : recorded.hostImports;
                for (const specifier of hosted) {
                    hostSpecifiers.add(specifier);
                }
            }
        }

        // fall back to all bundle host imports for legacy v2 manifests without per-chunk host imports
        if (!hasRecordedHostImports) {
            for (const specifier of this.imports.keys()) {
                hostSpecifiers.add(specifier);
            }
        }

        // add the chunks of each host export it imports
        const below = imports === "all" ? "all" : "static";
        for (const specifier of hostSpecifiers) {
            const host = this.#host();
            const exported = present(host.exports.get(specifier), `host export '${specifier}'`);
            const root = this.#facade(specifier)?.target ?? exported.chunk;
            for (const [digest, bundle] of host.#reach(root, below).chunks) {
                reached.set(digest, bundle);
            }
        }

        return { chunks: reached, host: hostSpecifiers };
    }

    /** Cache the bundle under a link key, retaining its blobs, which are stored already. */
    async cache(key: Digest, store: BuildStore): Promise<void> {
        await store.cache.set(key, {
            kind: "bundle",
            manifest: this.digest,
            blobs: [...this.chunks.values()]
                .map((chunk) => chunk.code)
                .concat([...this.assets.values()]),
        });
    }

    /** Store the files the store lacks, then attach them to the first image. */
    async attach(store: BuildStore, pageEntries?: ReadonlySet<string>): Promise<void> {
        // write the missing files once, as a registry skips the blobs it has
        const listed = this.files();
        const sizes = await store.sizes(listed.map((file) => file.digest));
        const missing = [
            ...new Set(listed.map((file) => file.digest).filter((digest) => !sizes.has(digest))),
        ];
        const written = await Promise.all(
            missing.map(async (digest) => ({ digest, bytes: await this.#bytes(digest) })),
        );
        await store.write(BuildObject.files(written), BuildOrigin.machine);
        for (const { digest, bytes } of written) {
            sizes.set(digest, bytes.byteLength);
        }

        // attach a single-image dynamic bundle to its image, else cache multi-image or static links
        if (BuildBundle.#isAttached(this)) {
            const directory = await BuildBundle.directory(this, store.environment.crypto);
            const attached = listed.map(({ path, digest }) => ({
                path: `${directory}${path}`,
                digest,
                size: present(sizes.get(digest), `the size of '${digest}'`),
                mediaType: MediaType.of(path),
            }));
            await store.attach(present(this.images[0], "an image"), attached);
        } else {
            const key = await BuildBundle.linkKey(
                { runtime: this.runtime, linkage: this.linkage, images: this.images, pageEntries },
                store.environment.crypto,
            );
            await this.cache(key, store);
        }
    }

    /** List the files by path and digest: the manifest, each chunk's code, each asset. */
    files(): { readonly path: string; readonly digest: Digest }[] {
        return [
            { path: MANIFEST_FILE, digest: this.digest },
            ...[...this.chunks].map(([digest, chunk]) => ({
                path: `${digest}.js`,
                digest: chunk.code,
            })),
            ...[...this.assets].map(([path, digest]) => ({ path, digest })),
        ];
    }

    /** List the attachment paths of its files, beside its manifest's. */
    paths(manifest: string): string[] {
        const directory = manifest.slice(0, -MANIFEST_FILE.length);

        return this.files().map(({ path }) => `${directory}${path}`);
    }

    /** Read a file's bytes by its digest: the manifest's canonical bytes, else a blob. */
    async #bytes(digest: Digest): Promise<Uint8Array<ArrayBuffer>> {
        return digest === this.digest
            ? new TextEncoder().encode(canonicalize(BuildBundle.#manifest(this)))
            : await this.#blob(digest);
    }

    /** Key digested chunks by their digests. */
    static chunked(digested: ReadonlyMap<string, DigestedChunk>): BuildBundleContent["chunks"] {
        const chunks = new Map<Digest, ChunkContent>();
        for (const { digest, ...chunk } of digested.values()) {
            // join the packages of chunks with the same code
            const known = chunks.get(digest)?.packages ?? [];
            const packages = [...new Set([...known, ...(chunk.packages ?? [])])].toSorted();
            chunks.set(digest, { ...chunk, packages });
        }

        return chunks;
    }

    /** Digest chunks and rewrite their imports. */
    static async address(
        files: readonly {
            readonly fileName: string;
            readonly code: string;
            readonly packages: readonly PackageId[];
        }[],
        isHosted: (specifier: string) => boolean,
        crypto: DigestCrypto,
    ): Promise<Map<string, DigestedChunk>> {
        // read each chunk's imports
        const own = new Set(files.map((file) => file.fileName));
        const read = await Promise.all(
            files.map(async (file) => {
                // split own and host imports
                const { code } = file;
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
                            : isHosted(specifier)
                              ? { host: BuildBundle.hostModule(specifier), specifier }
                              : undefined;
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
                        : JSON.stringify(`./${span.target.host}`),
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
            const pathOf = (span: Span) =>
                "path" in span.target
                    ? `${present(digests.get(span.target.path), "the imported chunk's digest")}.js`
                    : span.target.host;
            const code = rewrite(each.code, each.spans, (span) =>
                JSON.stringify(`./${pathOf(span)}`),
            );

            // record the own chunks and host specifiers it imports, statically and dynamically, once each
            const imported = (load: Span["load"]) => [
                ...new Set(
                    each.spans.flatMap((span) =>
                        span.load === load && "path" in span.target
                            ? [
                                  present(
                                      digests.get(span.target.path),
                                      "the imported chunk's digest",
                                  ),
                              ]
                            : [],
                    ),
                ),
            ];
            const hosted = (load: Span["load"]) => [
                ...new Set(
                    each.spans.flatMap((span) =>
                        span.load === load && "host" in span.target ? [span.target.specifier] : [],
                    ),
                ),
            ];
            digested.set(each.file.fileName, {
                digest,
                code,
                imports: imported("static"),
                dynamicImports: imported("dynamic"),
                hostImports: hosted("static"),
                dynamicHostImports: hosted("dynamic"),
                packages: each.file.packages,
                assets: [...new Set(each.assets)].toSorted(),
            });
        }

        return digested;
    }

    /** Make the manifest of a bundle's fields. */
    static #manifest(bundle: BundleFields): BuildBundleManifest {
        return {
            format: BUNDLE_FORMAT.tag,
            runtime: bundle.runtime,
            linkage: bundle.linkage,
            images: [...bundle.images],
            chunks: Object.fromEntries(
                [...bundle.chunks].map(([digest, each]) => [
                    digest,
                    {
                        code: each.code,
                        imports: [...each.imports],
                        dynamicImports: [...each.dynamicImports],
                        ...(each.hostImports === undefined
                            ? {}
                            : { hostImports: [...each.hostImports] }),
                        ...(each.dynamicHostImports === undefined
                            ? {}
                            : { dynamicHostImports: [...each.dynamicHostImports] }),
                        ...(each.packages === undefined || each.packages.length === 0
                            ? {}
                            : { packages: [...each.packages] }),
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
                        ...(each.facade === undefined ? {} : { facade: each.facade }),
                        stylesheets: [...each.stylesheets],
                        assets: [...each.assets],
                    },
                ]),
            ),
            imports: Object.fromEntries(
                [...bundle.imports].map(([specifier, names]) => [specifier, [...names]]),
            ),
            assets: Object.fromEntries(bundle.assets),
        };
    }
}

/** A chunk: its code, as text or blobs, and the chunks it imports. */
export interface Chunk<Value extends string> {
    /** Its code, importing chunks by digest. */
    readonly code: Value;
    /** The chunks of its bundle it imports statically. */
    readonly imports: readonly Digest[];
    /** The chunks of its bundle it imports dynamically. */
    readonly dynamicImports: readonly Digest[];
    /** The host specifiers it imports statically, absent in legacy v2 manifests. */
    readonly hostImports?: readonly string[] | undefined;
    /** The host specifiers it imports dynamically, absent in legacy v2 manifests. */
    readonly dynamicHostImports?: readonly string[] | undefined;
    /** The packages whose catalogs translate its messages, absent without one. */
    readonly packages?: readonly PackageId[] | undefined;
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
    /** The imported chunk, or the bundle path and specifier of the host module. */
    readonly target:
        | { readonly path: string }
        | { readonly host: string; readonly specifier: string };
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
