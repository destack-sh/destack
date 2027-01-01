import MagicString, { type SourceMap } from "magic-string";
import { type ESTree, parseSync } from "rolldown/utils";
import { type OutputChunk, type Plugin, rolldown } from "rolldown";
import {
    DependencyName,
    type PackageId,
    PackageModule,
    PackageRole,
    SideEffects,
    OriginPath,
} from "@destack/package";
import { isHostModule, isRuntimeModule } from "@destack/package/bun";
import {
    BuildImage,
    BuildManifest,
    ImportMap,
    MODULE_TYPE,
    ModuleResolution,
    PackageOutput,
    parseImports,
    ViewDescription,
    type BuildReader,
} from "@destack/package/manifest";
import { Catalog } from "@destack/locale";
import type { PackageFile } from "@destack/package/file";
import { children } from "@destack/package/vite";
import type { BundleMode } from "@destack/package/build";
import { canonicalize, Digest, found, nth, Ordinal, present } from "@destack/schema";
import { BuildError } from "../error/index.ts";
import type { BuildStore } from "../store/store.ts";
import {
    BuildBundle,
    type BundleExport,
    type BuildBundleLinkage,
    type BuildBundleRuntime,
    LINK_CACHE_KEY,
    PUBLISHED_URL,
    WHOLE_MODULE,
} from "./bundle.ts";

/**
 * The least entries sharing the modules of a chunk, from the most shared chunks down.
 *
 * A module's imports are shared by at least as many entries, so chunks never import in a circle.
 * Each step is about a quarter of the last, so a page loads few modules it does not use.
 */
const SHARE_COUNTS = [64, 16, 5, 2] as const;

/** Priority offset above the largest share count, putting page groups first. */
const PAGE_GROUP_PRIORITY = Math.max(...SHARE_COUNTS) + 1;

/** The least bytes of a chunk that few entries share, about three network packets. */
const MIN_CHUNK_SIZE = 4_096;

/** The service worker export, linked in its own pass. */
const SERVICE_MODULE = "@destack/view/service";

/** The URL prefixes of builds and modules. */
const PREFIXES = { builds: `${OriginPath.build}/`, modules: `${OriginPath.module}/` };

/** A build's URL in an import map, by the build's digest. */
const BUILD_URL = /\/\.destack\/build\/(?<digest>[0-9a-f]{64})\//gu;

/** The directory of a bundle's assets, beside its chunks. */
const ASSET_DIRECTORY = "asset";

/** The path of a compiled directory. */
const URL_DIRECTORY = /^(?<directory>.*\/asset\/[0-9a-f]{64}\/)/u;

/** The variable holding the files Vite preloads before a dynamic import, relative to the module. */
const PRELOADS = "__vite__mapDeps";

/** The bundler id suffix for `.cjs` modules that npm builds ship as ES modules. */
const MODULE_SUFFIX = ".mjs";

/** The suffix of a stylesheet's path. */
const STYLESHEET_SUFFIX = ".css";

/** The linker of code into bundles. */
export class BuildLinker {
    /** The store. */
    readonly #store: BuildStore;
    /** The mode of the images, whose release bundles it minifies. */
    readonly #mode: BundleMode;

    /** Link in a store, for images built in a mode. */
    constructor(store: BuildStore, mode: BundleMode) {
        this.#store = store;
        this.#mode = mode;
    }

    /** Link a set of images for a runtime, in any order. */
    async link(
        runtime: BuildBundleRuntime,
        images: readonly Digest[],
        linkage: BuildBundleLinkage,
        options?: { readonly pageEntries?: ReadonlySet<string> },
    ): Promise<BuildBundle> {
        // sort the images: a bundle is identified by its set of images
        const store = this.#store;
        const pageEntries = options?.pageEntries ?? new Set<string>();
        images = [...new Set(images)].toSorted();
        const attributes = { "destack.build.link.runtime": runtime };

        return await store.scope.span("destack.build.link", attributes, async (span) => {
            // reuse the images' bundle when already attached or cached for these page entries
            const attached = await BuildBundle.find(
                { runtime, linkage, images, pageEntries },
                store,
            );
            if (attached !== undefined) {
                span.setAttributes({ "destack.build.link.cache": "attached" });

                return attached;
            }

            // reuse a bundle of the same code, bound to these images
            const link = await store.scope.span("destack.build.link.open", {}, () =>
                BuildLink.open(runtime, images, linkage, store, this.#mode, pageEntries),
            );
            const key = await store.scope.span("destack.build.link.key", {}, () => link.key());
            span.setAttributes({ "destack.build.link.key": key });
            const cached = await BuildBundle.cached(key, images, store);
            if (cached !== undefined) {
                await store.scope.span("destack.build.link.attach", {}, () =>
                    cached.attach(store, pageEntries),
                );
                span.setAttributes({ "destack.build.link.cache": "cached" });

                return cached;
            }

            // link, attach and cache it
            const bundle = await link.bundle();
            const code = await Promise.all(
                [...bundle.chunks.keys()].map((chunk) => bundle.code(chunk)),
            );
            span.setAttributes({ "destack.build.link.bytes": BuildBundle.bytes(code) });
            await store.scope.span("destack.build.link.attach", {}, async () => {
                await bundle.attach(store, pageEntries);
                await bundle.cache(key, store);
            });
            span.setAttributes({ "destack.build.link.cache": "linked" });

            return bundle;
        });
    }

    /** Link a layer's platform and apps for each of some runtimes. */
    async layer(
        images: readonly Digest[],
        runtimes: readonly BuildBundleRuntime[],
    ): Promise<BuildBundle[]> {
        // read each image's root
        const store = this.#store;
        const roots = await Promise.all(
            images.map(async (image) => await store.get((await store.image(image)).root)),
        );
        const platform = images.filter((_, index) => BuildBundle.isPlatform(nth(roots, index)));
        if (platform.length === 0) {
            return [];
        }

        // link each runtime's platform and its apps concurrently across runtimes
        const groups = await Promise.all(
            runtimes.map(async (runtime) => {
                // collect the platform specifiers that installable app views import
                const installable = images
                    .map((image, index) => ({ image, root: nth(roots, index) }))
                    .filter(({ root }) => BuildBundle.isInstallable(root, runtime));
                const pageEntries =
                    runtime === "browser"
                        ? await this.#pageEntries(
                              runtime,
                              installable.map(({ image }) => image),
                          )
                        : new Set<string>();

                // link the platform with those page entries, then bind each app to it
                const host = await this.link(runtime, platform, "static", { pageEntries });
                const apps = await Promise.all(
                    installable.map(({ image }) => this.#linkApp(runtime, image, host)),
                );

                return [host, ...apps];
            }),
        );

        return groups.flat();
    }

    /** Collect the bare specifiers that installable app views import statically or dynamically. */
    async #pageEntries(
        runtime: BuildBundleRuntime,
        images: readonly Digest[],
    ): Promise<ReadonlySet<string>> {
        // walk each view's compiled modules, following imports alone so worker URLs stay out
        const store = this.#store;
        const specifiers = new Set<string>();
        for (const image of images) {
            const reader = await store.contents((await store.image(image)).root);
            const outputs = BuildManifest.outputs(reader.manifest, runtime);
            const queue = outputs.flatMap((output) =>
                PackageOutput.pages({ views: output.views }).flatMap((page) => page.paths),
            );
            const seen = new Set<string>(queue);
            for (let index = 0; index < queue.length; index += 1) {
                const path = nth(queue, index);
                if (!(await reader.has(path))) {
                    continue;
                }
                const file = await reader.file(path);
                if (file.mediaType !== MODULE_TYPE) {
                    continue;
                }
                const code = new TextDecoder().decode(await reader.load(file.path));
                const [imports] = await parseImports(code);
                for (const imported of imports) {
                    const { specifier } = imported;
                    if (typeof specifier !== "string") {
                        continue;
                    }
                    if (ImportMap.isBare(specifier)) {
                        specifiers.add(specifier);
                    } else if (specifier.startsWith("./") || specifier.startsWith("../")) {
                        const resolved = new URL(
                            specifier,
                            `https://build.invalid/${path}`,
                        ).pathname.slice(1);
                        if (!seen.has(resolved)) {
                            seen.add(resolved);
                            queue.push(resolved);
                        }
                    }
                }
            }
        }

        return specifiers;
    }

    /** Link an app for each runtime a store's layer bundles, refusing one its platform lacks. */
    async app(image: Digest, platforms: BuildStore): Promise<BuildBundle[]> {
        // read the app's root and the runtimes the platform layer bundles that it has code for
        const store = this.#store;
        const root = await store.get((await store.image(image)).root);
        const runtimes = BuildBundle.bundled(platforms.layer).filter((each) =>
            BuildBundle.isInstallable(root, each),
        );

        // link a release for each runtime in parallel
        return await Promise.all(
            runtimes.map(async (runtime) => {
                // bind it to the layer's platform
                const platform = await BuildBundle.platform(
                    runtime,
                    platforms.layer,
                    platforms.environment.crypto,
                );

                return await this.#linkApp(runtime, image, platform);
            }),
        );
    }

    /** Link an app's image and bind it to its host. */
    async #linkApp(
        runtime: BuildBundleRuntime,
        image: Digest,
        host: BuildBundle,
    ): Promise<BuildBundle> {
        // bind the image's link
        const linked = await this.link(runtime, [image], "dynamic");

        return linked.bind(host);
    }
}

/** One link of some images. */
class BuildLink {
    /** The runtime. */
    readonly runtime: BuildBundleRuntime;
    /** The store. */
    readonly store: BuildStore;
    /** The images it links. */
    readonly images: readonly Digest[];
    /** How it links the engine. */
    readonly linkage: BuildBundleLinkage;
    /** The engine packages it imports from its host by name, none for a static link. */
    readonly hosted: ReadonlySet<string>;
    /** The roots of the images. */
    readonly roots: readonly BuildManifest[];
    /** The images with modules or pages for the runtime. */
    readonly members: readonly BuildImage[];
    /** Their merged import map. */
    readonly map: ImportMap;
    /** The resolution of their modules, absent without a member. */
    readonly resolution: ModuleResolution | undefined;
    /** Each build's id: the digest of its code for the runtime. */
    readonly #ids: ReadonlyMap<Digest, Digest>;
    /** The engine builds its host serves, none for a static link. */
    readonly #hostedBuilds: ReadonlySet<Digest>;
    /** The reader of each build of the images. */
    readonly #readers: ReadonlyMap<Digest, BuildReader>;
    /** The mode of the images, whose release bundles it minifies. */
    readonly mode: BundleMode;
    /** Entry keys reached by pages, used to keep page chunks apart from worker and server code. */
    readonly pageEntries: ReadonlySet<string>;

    /** Keep a link's images and what it reads of them. */
    private constructor(
        mode: BundleMode,
        runtime: BuildBundleRuntime,
        store: BuildStore,
        images: readonly Digest[],
        linkage: BuildBundleLinkage,
        hosted: { readonly names: ReadonlySet<string>; readonly builds: ReadonlySet<Digest> },
        roots: readonly BuildManifest[],
        members: readonly BuildImage[],
        map: ImportMap,
        resolution: ModuleResolution | undefined,
        ids: ReadonlyMap<Digest, Digest>,
        readers: ReadonlyMap<Digest, BuildReader>,
        pageEntries: ReadonlySet<string>,
    ) {
        // keep the fields
        this.mode = mode;
        this.runtime = runtime;
        this.store = store;
        this.images = images;
        this.linkage = linkage;
        this.hosted = hosted.names;
        this.#hostedBuilds = hosted.builds;
        this.roots = roots;
        this.members = members;
        this.map = map;
        this.resolution = resolution;
        this.#ids = ids;
        this.#readers = readers;
        this.pageEntries = pageEntries;
    }

    /** Open a link of some images: their roots, import map, build ids and hosted modules. */
    static async open(
        runtime: BuildBundleRuntime,
        images: readonly Digest[],
        linkage: BuildBundleLinkage,
        store: BuildStore,
        mode: BundleMode,
        pageEntries: ReadonlySet<string> = new Set(),
    ): Promise<BuildLink> {
        // open every build of the images at once
        const opened = await Promise.all(images.map((image) => store.image(image)));
        const readers = await store.readers(
            opened.flatMap((value) => BuildImage.builds(value)),
            ["exports"],
        );
        const read = async (digest: Digest) => found(readers, digest);

        // read the roots in package order
        const values = opened.toSorted((left, right) =>
            Ordinal.compare(
                found(readers, left.root).manifest.package.name,
                found(readers, right.root).manifest.package.name,
            ),
        );
        const roots = values.map((value) => found(readers, value.root).manifest);

        // take the images whose roots export modules or pages
        const outputs = await Promise.all(
            values.map((value) => found(readers, value.root).outputs(runtime)),
        );
        const members = values.filter((_, index) =>
            nth(outputs, index).some(
                (output) =>
                    Object.keys(output.exports).length > 0 ||
                    PackageOutput.pages(output).length > 0,
            ),
        );

        // resolve the modules in one map
        const maps = await Promise.all(
            members.map((value) => BuildImage.scope(value, runtime, PREFIXES.builds, read)),
        );

        // take each build's id
        const map = ImportMap.merge(maps);
        const builds = new Set([
            ...members.map((value) => value.root),
            ...[...canonicalize(map).matchAll(BUILD_URL)].map((match) =>
                Digest.parse(present(match.groups?.["digest"], "a build")),
            ),
        ]);
        const ids = new Map(
            await Promise.all(
                [...builds].map(
                    async (build) =>
                        [
                            build,
                            await BuildLink.#code(found(readers, build), runtime, store),
                        ] as const,
                ),
            ),
        );

        // take the engine packages a dynamic link imports from its host
        const hosted =
            linkage === "static"
                ? { names: new Set<string>(), builds: new Set<Digest>() }
                : BuildLink.#hosted(map, members, readers);

        // resolve the modules before any cache answers for the images, refusing two builds of one package
        const resolution =
            members.length === 0
                ? undefined
                : await store.scope.span("destack.build.link.resolve", {}, () =>
                      ModuleResolution.of(
                          map,
                          present(members[0], `an image with a ${runtime} output`).root,
                          (specifier) => BuildLink.isHosted(specifier, hosted.names),
                          PREFIXES,
                          read,
                          async (build) => found(ids, build),
                          store.environment.crypto,
                      ),
                  );

        return new BuildLink(
            mode,
            runtime,
            store,
            images,
            linkage,
            hosted,
            roots,
            members,
            map,
            resolution,
            ids,
            readers,
            pageEntries,
        );
    }

    /** Take the engine packages of some images: their builtins and their mapped engine builds. */
    static #hosted(
        map: ImportMap,
        members: readonly BuildImage[],
        readers: ReadonlyMap<Digest, BuildReader>,
    ): { readonly names: Set<string>; readonly builds: Set<Digest> } {
        // take the builtins the images leave to their host
        const names = new Set(members.flatMap((member) => member.builtins));
        const builds = new Set<Digest>();

        // take each mapped engine build outside the link's own roots, by its package's name
        const roots = new Set(members.map((member) => member.root));
        const targets = [map.imports, ...Object.values(map.scopes)].flatMap((each) =>
            Object.values(each),
        );
        for (const target of targets) {
            const [matched] = target.matchAll(BUILD_URL);
            const build = Digest.parse(
                present(matched?.groups?.["digest"], `build of '${target}'`),
            );
            const { manifest } = found(readers, build);
            if (
                !roots.has(build) &&
                BuildBundle.isPlatform(manifest) &&
                BuildManifest.isPackage(manifest)
            ) {
                names.add(BuildManifest.package(manifest).name);
                builds.add(build);
            }
        }

        return { names, builds };
    }

    /** Report whether a specifier imports a module of some packages. */
    static isHosted(specifier: string, names: ReadonlySet<string>): boolean {
        return (
            ImportMap.isBare(specifier) &&
            !PackageModule.isSpecifier(specifier) &&
            names.has(DependencyName.of(specifier))
        );
    }

    /** Open a build of the link's images. */
    read(build: Digest): Promise<BuildReader> {
        return Promise.resolve(found(this.#readers, build));
    }

    /** Read a build's id. */
    id(build: Digest): Digest {
        return present(this.#ids.get(build), `build '${build}'`);
    }

    /** Read the bundle path of a build's copied file. */
    asset(build: Digest, path: string): string {
        return `${ASSET_DIRECTORY}/${this.id(build)}/${path}`;
    }

    /** Read the name a browser link publishes a build's file by, absent for another file. */
    async published(build: Digest, path: string): Promise<string | undefined> {
        // publish the browser outputs' assets alone
        if (this.runtime !== "browser") {
            return undefined;
        }
        const reader = await this.read(build);
        const directory = BuildManifest.outputs(reader.manifest, this.runtime)
            .map((output) => `${ViewDescription.assets(output)}/`)
            .find((each) => path.startsWith(each));

        return directory === undefined ? undefined : path.slice(directory.length);
    }

    /** List a build's own catalogs a browser link publishes, by bundle path. */
    async #catalogs(build: Digest): Promise<Map<string, PackageFile>> {
        // publish the catalogs of Destack packages to pages alone
        const reader = await this.read(build);
        if (this.runtime !== "browser" || !BuildManifest.isPackage(reader.manifest)) {
            return new Map();
        }

        // take its own, and a root's of the unpublished dependencies it bundles
        const { id } = reader.manifest.package;
        const isRoot = this.members.some((member) => member.root === build);
        const catalogs = (await reader.files()).flatMap((file) => {
            // leave out other files
            const at = Catalog.at(file.path);
            if (at === undefined || (at.dependency !== undefined && !isRoot)) {
                return [];
            }

            // write its path below its package
            const { dependency = id, locale } = at;

            return [[BuildBundle.catalog({ package: dependency, locale }), file] as const];
        });

        return new Map(catalogs);
    }

    /** List the packages whose catalogs translate the modules of a chunk. */
    async #packages(chunk: OutputChunk, resolution: ModuleResolution): Promise<PackageId[]> {
        // find the builds of its modules
        const builds = new Set(
            chunk.moduleIds.flatMap((id) => resolution.locate(BuildLink.#url(id))?.build ?? []),
        );

        // take the packages of the catalogs each publishes
        const listed = await Promise.all([...builds].map((build) => this.#catalogs(build)));
        const packages = listed.flatMap((catalogs) =>
            [...catalogs.keys()].flatMap((path) => Catalog.at(path)?.dependency ?? []),
        );

        return [...new Set(packages)];
    }

    /** Digest a build's code for a runtime. */
    static async #code(
        reader: BuildReader,
        runtime: BuildBundleRuntime,
        store: BuildStore,
    ): Promise<Digest> {
        // read the runtime's outputs
        const root = reader.manifest;
        const outputs = Object.entries(root.outputs).filter(
            ([, output]) => output.runtime === runtime,
        );

        // digest them with their loaded files
        const code = {
            package: root.package.name,
            isPackage: BuildManifest.isPackage(root),
            role: root.role,
            sideEffects: root.sideEffects,
            outputs: outputs.map(([name, output]) => ({
                output,
                loaded: present(root.lists.outputs[name], `output '${name}'`).digest,
            })),
        };

        return await Digest.json(code, store.environment.crypto);
    }

    /** Digest what a link reads: roots, import map and hosted modules, each build by its id. */
    async key(): Promise<Digest> {
        // rename each build URL to its id before the digest sorts them
        const renamed = (url: string) =>
            url.replaceAll(
                BUILD_URL,
                (_, build: string) => `${PREFIXES.builds}${this.id(Digest.parse(build))}/`,
            );
        const targets = (record: Readonly<Record<string, string>>) =>
            Object.fromEntries(Object.entries(record).map(([key, url]) => [key, renamed(url)]));
        const read = {
            roots: this.roots.map((root) => ({ package: root.package.name, role: root.role })),
            members: this.members.map((value) => renamed(`${PREFIXES.builds}${value.root}/`)),
            imports: targets(this.map.imports),
            scopes: Object.fromEntries(
                Object.entries(this.map.scopes).map(([prefix, each]) => [
                    renamed(prefix),
                    targets(each),
                ]),
            ),
        };

        // take the version of each package a static link bundles, whose package module has it
        const versions = [...this.#ids.keys()]
            .map((build) => found(this.#readers, build).manifest)
            .filter((manifest) => BuildManifest.isPackage(manifest))
            .map(({ package: { name, version } }) => `${name}@${version}`)
            .toSorted((left, right) => Ordinal.compare(left, right));

        // take the catalogs a browser link publishes
        const builds = [...this.#ids.keys()].filter((build) => !this.#hostedBuilds.has(build));
        const listed = await Promise.all(builds.map((build) => this.#catalogs(build)));
        const catalogs = Object.fromEntries(
            listed.flatMap((each) => [...each].map(([path, { digest }]) => [path, digest])),
        );

        // digest it with how it links the engine
        const pageEntries = [...this.pageEntries].toSorted((left, right) =>
            Ordinal.compare(left, right),
        );

        return await Digest.json(
            {
                cacheKey: LINK_CACHE_KEY,
                mode: this.mode,
                runtime: this.runtime,
                linkage: this.linkage,
                hosted: [...this.hosted].toSorted((left, right) => Ordinal.compare(left, right)),
                read,
                catalogs,
                ...(this.linkage === "static" ? { versions } : {}),
                ...(pageEntries.length === 0 ? {} : { pageEntries }),
            },
            this.store.environment.crypto,
        );
    }

    /** Bundle the images' code. */
    async bundle(): Promise<BuildBundle> {
        // link an empty bundle
        const { runtime, linkage, store, images, roots, members, map, resolution } = this;
        const { crypto } = store.environment;
        if (resolution === undefined) {
            const empty = {
                chunks: new Map(),
                exports: new Map(),
                imports: new Map(),
                assets: new Map(),
            };

            return await BuildBundle.of({ runtime, linkage, images, ...empty }, crypto);
        }

        // export the specifiers and pages, leaving the host's
        const entries = new Map(
            Object.entries(map.imports).flatMap(([specifier, target]) => {
                const [build = "", ...path] = target.slice(PREFIXES.builds.length).split("/");
                const url = resolution.url(Digest.parse(build), path.join("/"));

                return BuildLink.isHosted(specifier, this.hosted)
                    ? []
                    : [[specifier, url] as const];
            }),
        );
        // export each page's files, omitting scenario pages from multi-image static platform bundles
        const pageKeys = new Set(this.pageEntries);
        const hasScenarios = this.linkage === "dynamic" || this.images.length === 1;
        for (const value of members) {
            const { manifest: root } = await this.read(value.root);
            const { name } = BuildManifest.package(root);
            for (const output of BuildManifest.outputs(root, runtime)) {
                // export each page's files
                const pages = hasScenarios
                    ? PackageOutput.pages(output)
                    : PackageOutput.pages({ views: output.views });
                for (const path of pages.flatMap((page) => page.paths)) {
                    // refuse a duplicate key
                    const key = BuildBundle.path(name, path);
                    const url = resolution.url(value.root, path);
                    if ((entries.get(key) ?? url) !== url) {
                        throw BuildError.of(
                            "LINK_INVALID",
                            `bundle of '${name}' is invalid: '${key}' is two modules`,
                        );
                    }
                    entries.set(key, url);
                    pageKeys.add(key);
                }
            }
        }

        // leave app package modules external in pages
        const installed = new Set(
            roots.flatMap((root) =>
                runtime === "browser" && PackageRole.isInstallable(root.role)
                    ? [PackageModule.specifier(BuildManifest.package(root).id)]
                    : [],
            ),
        );

        // bundle the entries into chunks
        return await this.#bundle(
            resolution,
            entries,
            installed,
            BuildLink.#reading(resolution, store),
            pageKeys,
        );
    }

    /** Bundle the entries. */
    async #bundle(
        resolution: ModuleResolution,
        entries: ReadonlyMap<string, string>,
        installed: ReadonlySet<string>,
        reading: ModuleReading,
        pageEntries: ReadonlySet<string>,
    ): Promise<BuildBundle> {
        // leave the host's modules external
        const { images, store, hosted } = this;
        const { scope } = store;
        const { crypto } = store.environment;
        const isExternal = (specifier: string) => BuildLink.isHosted(specifier, hosted);

        // expose a static link's bare imports of packages
        const isExposed = async (specifier: string, importer: string, resolved: string) => {
            if (this.linkage === "dynamic" || !ImportMap.isBare(specifier)) {
                return false;
            }
            const located = present(resolution.locate(importer), `module '${importer}'`);
            const { manifest } = await this.read(located.build);
            if (!BuildManifest.isPackage(manifest)) {
                return false;
            }

            // read the import's build
            const target = present(resolution.locate(resolved), `module '${resolved}'`);
            const imported = (await this.read(target.build)).manifest;

            return BuildManifest.isPackage(imported);
        };

        // link the service worker in its own pass
        const service = this.linkage === "static" ? entries.get(SERVICE_MODULE) : undefined;
        const shared =
            service === undefined
                ? entries
                : new Map([...entries].filter(([key]) => key !== SERVICE_MODULE));

        // bundle the shared entries, minified for a release
        const primary = await this.#generate(shared, {
            resolution,
            installed,
            reading,
            isExternal,
            isExposed,
            splitting: this.linkage === "static" ? "tiers" : "default",
            pageEntries,
        });

        // find the packages whose catalogs translate each chunk
        const translated = await Promise.all(
            primary.chunks.map((chunk) => this.#packages(chunk, resolution)),
        );

        // digest the chunks
        const digested = await scope.span("destack.build.link.address", {}, () =>
            BuildBundle.address(
                primary.chunks.map((chunk, index) => ({
                    fileName: chunk.fileName,
                    code: chunk.code,
                    packages: nth(translated, index),
                })),
                isExternal,
                crypto,
            ),
        );

        // export each entry from its chunk
        const byModule = new Map(
            primary.chunks.flatMap((chunk) =>
                chunk.facadeModuleId === null
                    ? []
                    : [[BuildLink.#url(chunk.facadeModuleId), chunk] as const],
            ),
        );
        const copied = new Map<string, Uint8Array<ArrayBuffer>>();
        const exports = new Map(
            await scope.span("destack.build.link.styles", {}, () =>
                Promise.all(
                    [...shared, ...primary.exposures].map(async ([key, url]) => {
                        // take the chunk, its stylesheets and assets
                        const chunk = present(byModule.get(url), `the entry chunk of '${key}'`);
                        const addressed = present(
                            digested.get(chunk.fileName),
                            `chunk '${chunk.fileName}'`,
                        );
                        const facade = BuildBundle.facade(addressed.code);
                        const files = await this.#files(url, resolution, reading, copied);

                        return [
                            key,
                            {
                                chunk: addressed.digest,
                                names: chunk.exports.toSorted(),
                                ...(facade === undefined ? {} : { facade }),
                                ...files,
                            },
                        ] as const;
                    }),
                ),
            ),
        );

        // bundle the service worker alone into one chunk
        if (service !== undefined) {
            const single = await this.#generate(new Map([[SERVICE_MODULE, service]]), {
                resolution,
                installed,
                reading,
                isExternal,
                isExposed: async () => false,
                splitting: "none",
                pageEntries: new Set(),
            });
            const chunk = present(single.chunks[0], "the service worker chunk");
            const packages = await this.#packages(chunk, resolution);
            const addressed = await BuildBundle.address(
                [{ fileName: chunk.fileName, code: chunk.code, packages }],
                isExternal,
                crypto,
            );
            const entry = present(addressed.get(chunk.fileName), `chunk '${chunk.fileName}'`);
            digested.set(`${entry.digest}.js`, entry);
            exports.set(SERVICE_MODULE, {
                chunk: entry.digest,
                names: chunk.exports.toSorted(),
                stylesheets: [],
                assets: [],
            });
        }

        // record the names imported from the host
        const imports = await BuildLink.#imported(primary.chunks, isExternal);

        // collect the assets, with the ones the builds publish by name
        const assets = new Map([...copied, ...(await this.#published()), ...primary.assets]);

        // link one stylesheet: of the whole host, else of each export
        const keys = [...exports.keys()];
        for (const group of this.linkage === "static" ? [keys] : keys.map((key) => [key])) {
            await BuildLink.#mergeStylesheets(group, exports, assets, crypto);
        }

        return await BuildBundle.of(
            {
                runtime: this.runtime,
                linkage: this.linkage,
                images,
                chunks: BuildBundle.chunked(digested),
                exports,
                imports,
                assets,
            },
            crypto,
        );
    }

    /** Run one Rolldown pass over a map of entries. */
    async #generate(
        entries: ReadonlyMap<string, string>,
        options: {
            readonly resolution: ModuleResolution;
            readonly installed: ReadonlySet<string>;
            readonly reading: ModuleReading;
            readonly isExternal: (specifier: string) => boolean;
            readonly isExposed: (
                specifier: string,
                importer: string,
                resolved: string,
            ) => Promise<boolean>;
            readonly splitting: "tiers" | "default" | "none";
            readonly pageEntries: ReadonlySet<string>;
        },
    ): Promise<{
        readonly chunks: OutputChunk[];
        readonly assets: readonly (readonly [string, Uint8Array<ArrayBuffer>])[];
        readonly exposures: Map<string, string>;
    }> {
        // map each entry url to a stable file name
        const { resolution, installed, reading, isExternal, isExposed, splitting, pageEntries } =
            options;
        const named = new Map(
            [...new Set(entries.values())].map((url, index) => [url, `entry-${index}.js`] as const),
        );
        const pageEntryIds = new Set(
            [...entries]
                .filter(([key]) => pageEntries.has(key))
                .map(([, url]) => BuildLink.#id(url)),
        );
        const pageModules = new Set<string>();
        const exposures = new Map<string, string>();
        const build = await rolldown({
            input: Object.fromEntries(
                [...named].map(([url, path]) => [path.slice(0, -3), BuildLink.#id(url)]),
            ),
            platform: "browser",
            logLevel: "silent",
            preserveEntrySignatures: "strict",
            plugins: [
                BuildLink.#plugin(resolution, reading, {
                    runtime: this.runtime,
                    asset: (owner, path) => this.asset(owner, path),
                    published: async (owner, path) => await this.published(owner, path),
                    installed,
                    isExternal,
                    isExposed,
                    named,
                    exposures,
                    pageEntryIds,
                    pageModules,
                }),
            ],
        });
        try {
            const generated = await this.store.scope.span("destack.build.link.rolldown", {}, () =>
                build.generate({
                    format: "esm",
                    // escape non-ASCII characters for one-byte V8 strings
                    charset: "ascii",
                    // leave a development bundle readable and unminified
                    minify: this.mode === "release",
                    sourcemap: false,
                    entryFileNames: (chunk) =>
                        (chunk.facadeModuleId === null
                            ? undefined
                            : named.get(BuildLink.#url(chunk.facadeModuleId))) ?? "[hash].js",
                    chunkFileNames: "[hash].js",
                    assetFileNames: `${ASSET_DIRECTORY}/[name]-[hash][extname]`,
                    ...(splitting === "tiers"
                        ? {
                              // group page modules ahead of non-page modules; later apps with new imports land in the non-page half
                              codeSplitting: {
                                  groups: [true, false].flatMap((isPage) =>
                                      SHARE_COUNTS.map((minShareCount) => ({
                                          name: (id: string) => {
                                              // match modules by build, page reachability and share count
                                              const located = resolution.locate(BuildLink.#url(id));

                                              return located === undefined ||
                                                  pageModules.has(id) !== isPage
                                                  ? null
                                                  : `${located.build}:${isPage ? "p" : "o"}:${minShareCount}`;
                                          },
                                          minShareCount,
                                          minSize: minShareCount === 2 ? MIN_CHUNK_SIZE : 0,
                                          priority:
                                              minShareCount + (isPage ? PAGE_GROUP_PRIORITY : 0),
                                      })),
                                  ),
                              },
                          }
                        : splitting === "none"
                          ? { codeSplitting: false }
                          : {}),
                }),
            );
            const chunks = generated.output.filter((file) => file.type === "chunk");
            const assets = generated.output.flatMap((file) =>
                file.type === "asset"
                    ? [
                          [
                              file.fileName,
                              typeof file.source === "string"
                                  ? new TextEncoder().encode(file.source)
                                  : Uint8Array.from(file.source),
                          ] as const,
                      ]
                    : [],
            );

            return { chunks, assets, exposures };
        } finally {
            await build.close();
        }
    }

    /** Read the assets and catalogs the link's builds publish by name, leaving the host's. */
    async #published(): Promise<Map<string, Uint8Array<ArrayBuffer>>> {
        // read each own build's published assets
        const published = new Map<
            string,
            { readonly digest: Digest; readonly bytes: Uint8Array<ArrayBuffer> }
        >();
        const builds = [...this.#ids.keys()].filter((build) => !this.#hostedBuilds.has(build));
        for (const build of builds) {
            // list the files below each of the build's asset directories for the runtime
            const reader = await this.store.contents(build);
            const directories = BuildManifest.outputs(reader.manifest, this.runtime).map(
                (output) => `${ViewDescription.assets(output)}/`,
            );
            const assets = (await reader.files()).flatMap((file) => {
                const directory = directories.find((each) => file.path.startsWith(each));

                return directory === undefined
                    ? []
                    : [{ file, path: BuildBundle.published(file.path.slice(directory.length)) }];
            });
            const catalogs = [...(await this.#catalogs(build))].map(([path, file]) => ({
                file,
                path,
            }));
            for (const { file, path } of [...assets, ...catalogs]) {
                // take each asset once by its name, refusing two assets of one name
                const known = published.get(path);
                if (known !== undefined && known.digest !== file.digest) {
                    throw BuildError.of(
                        "LINK_INVALID",
                        `bundle asset '${path}' is invalid: two builds publish it`,
                    );
                }
                published.set(path, { digest: file.digest, bytes: await reader.load(file.path) });
            }
        }

        return new Map([...published].map(([path, each]) => [path, each.bytes]));
    }

    /** List an entry's own stylesheets and the assets they and its chunks load. */
    async #files(
        url: string,
        resolution: ModuleResolution,
        reading: ModuleReading,
        copied: Map<string, Uint8Array<ArrayBuffer>>,
    ): Promise<{ readonly stylesheets: string[]; readonly assets: string[] }> {
        // leave stylesheets and assets to pages
        if (this.runtime !== "browser") {
            return { stylesheets: [], assets: [] };
        }

        // take the entry's own stylesheets and assets
        const { build, path } = present(resolution.locate(url), `module '${url}'`);
        const outputs = await (await this.read(build)).outputs("browser");
        const exported = outputs.flatMap((output) =>
            Object.values(output.exports).filter((each) => each.path === path),
        );
        const pages = outputs.flatMap((output) =>
            [
                ...Object.values(output.views),
                ...(output.scenario === undefined ? [] : [output.scenario]),
            ].filter((page) => page.entrypoint === path),
        );
        const ownStylesheets = path.endsWith(STYLESHEET_SUFFIX)
            ? [path]
            : [...exported, ...pages].flatMap((each) => each.stylesheets);
        const ownAssets = exported.flatMap((each) => each.assets);

        // add the reached non-hosted builds' stylesheets and assets
        const links = await resolution.links(url, reading.load, this.#hostedBuilds);
        const own = (paths: readonly string[]) => paths.map((each) => resolution.url(build, each));
        const stylesheets = [...new Set([...own(ownStylesheets), ...links.stylesheets])];
        const assets = [...new Set([...own(ownAssets), ...links.assets])];
        const listed: { readonly stylesheets: string[]; readonly assets: string[] } = {
            stylesheets: [],
            assets: [],
        };
        for (const file of [...stylesheets, ...assets]) {
            // find the file's published name, if any
            const located = present(resolution.locate(file), `file '${file}'`);
            const name = await this.published(located.build, located.path);

            // take a published file by its name
            let bundled: string;
            if (name !== undefined) {
                bundled = BuildBundle.published(name);
            }
            // copy another file once
            else {
                bundled = this.asset(located.build, located.path);
                if (!copied.has(bundled)) {
                    copied.set(bundled, present(await reading.asset(file), `file '${file}'`));
                }
            }

            // list it once as a stylesheet or an asset
            const list = stylesheets.includes(file) ? listed.stylesheets : listed.assets;
            if (!list.includes(bundled)) {
                list.push(bundled);
            }
        }

        return listed;
    }

    /** Merge the stylesheets of some exports into one, leaving out files no export lists. */
    static async #mergeStylesheets(
        keys: readonly string[],
        exports: Map<string, BundleExport>,
        assets: Map<string, Uint8Array<ArrayBuffer>>,
        crypto: BuildStore["environment"]["crypto"],
    ): Promise<void> {
        // list the stylesheets, leaving a single one alone
        const styled = keys.filter((key) => found(exports, key).stylesheets.length > 0);
        const paths = new Set(styled.flatMap((key) => found(exports, key).stylesheets));
        if (paths.size < 2) {
            return;
        }

        // write them into one file, in order
        const sheets = [...paths].map((path) => found(assets, path));
        const newline = new TextEncoder().encode("\n");
        const blob = new Blob(sheets.flatMap((sheet) => [sheet, newline]));
        const merged = new Uint8Array(await blob.arrayBuffer());
        const address = `${ASSET_DIRECTORY}/${await Digest.of(merged, crypto)}.css`;
        assets.set(address, merged);
        for (const key of styled) {
            exports.set(key, { ...found(exports, key), stylesheets: [address] });
        }

        // remove files no export lists, except those that pages load by their published name
        const listed = new Set(
            [...exports.values()].flatMap((each) => [...each.stylesheets, ...each.assets]),
        );
        for (const path of paths) {
            if (!listed.has(path) && !path.startsWith(BuildBundle.published(""))) {
                assets.delete(path);
            }
        }
    }

    /** Collect the names imported from the host, by specifier. */
    static async #imported(
        outputs: readonly OutputChunk[],
        isHosted: (specifier: string) => boolean,
    ): Promise<Map<string, string[]>> {
        const names = new Map<string, Set<string>>();
        for (const chunk of outputs) {
            const [imports] = await parseImports(chunk.code);
            for (const imported of imports) {
                // take a host import's names
                const { specifier } = imported;
                if (typeof specifier !== "string" || !isHosted(specifier)) {
                    continue;
                }
                const taken = names.get(specifier) ?? new Set<string>();
                names.set(specifier, taken);

                // take the names
                const statement =
                    imported.type === "dynamic"
                        ? undefined
                        : chunk.code.slice(imported.importStart, imported.importEnd);
                for (const name of statement === undefined
                    ? [WHOLE_MODULE]
                    : statementNames(statement)) {
                    taken.add(name);
                }
            }
        }

        return new Map([...names].map(([specifier, taken]) => [specifier, [...taken].toSorted()]));
    }

    /** Read the images' files. */
    static #reading(resolution: ModuleResolution, store: BuildStore): ModuleReading {
        // read each build once
        const readers = new Map<Digest, Promise<BuildReader>>();
        const contents = (url: string) => {
            // locate the URL's build
            const located = present(resolution.locate(url), `module '${url}'`);
            const reading = readers.get(located.build) ?? store.contents(located.build);
            readers.set(located.build, reading);

            return { reading, path: located.path };
        };

        return {
            load: async (url) => {
                // read a module's code
                const { reading, path } = contents(url);
                const build = await reading;
                const file = (await build.has(path)) ? await build.file(path) : undefined;

                return file?.mediaType === MODULE_TYPE
                    ? new TextDecoder().decode(await build.load(file.path))
                    : undefined;
            },
            map: async (url) => {
                // read a module's source map
                const { reading, path } = contents(url);
                const build = await reading;
                const mapped = `${path}.map`;

                return (await build.has(mapped))
                    ? new TextDecoder().decode(await build.load(mapped))
                    : undefined;
            },
            directory: async (url) => {
                // list a compiled directory's files
                const { reading, path } = contents(url);
                const directory = URL_DIRECTORY.exec(path)?.groups?.["directory"];
                if (directory === undefined) {
                    return [url];
                }
                const { build } = present(resolution.locate(url), `file '${url}'`);
                const files = await (await reading).files();

                return files
                    .filter((file) => file.path.startsWith(directory))
                    .map((file) => resolution.url(build, file.path));
            },
            asset: async (url) => {
                // read a file
                const { reading, path } = contents(url);
                const build = await reading;

                return (await build.has(path)) ? await build.load(path) : undefined;
            },
            hasSideEffects: async (url) => {
                // match the side effects
                const { reading, path } = contents(url);
                const { manifest } = await reading;
                const output = present(
                    Object.values(manifest.outputs).find((each) =>
                        path.startsWith(`${each.directory}/`),
                    ),
                    `the output of module '${url}'`,
                );

                return SideEffects.has(
                    manifest.sideEffects,
                    path.slice(output.directory.length + 1),
                );
            },
        };
    }

    /** Make the Rolldown plugin. */
    static #plugin(
        resolution: ModuleResolution,
        reading: ModuleReading,
        options: {
            readonly runtime: BuildBundleRuntime;
            readonly asset: (build: Digest, path: string) => string;
            readonly published: (build: Digest, path: string) => Promise<string | undefined>;
            readonly installed: ReadonlySet<string>;
            readonly isExternal: (specifier: string) => boolean;
            readonly isExposed: (
                specifier: string,
                importer: string,
                resolved: string,
            ) => Promise<boolean>;
            readonly named: ReadonlyMap<string, string>;
            readonly exposures: Map<string, string>;
            readonly pageEntryIds: ReadonlySet<string>;
            readonly pageModules: Set<string>;
        },
    ): Plugin {
        const emitted = new Map<string, string>();
        const exposed = new Set<string>();

        return {
            name: "@destack/build/bundle",
            buildEnd() {
                // walk static and dynamic imports from page entries to mark page-reached modules
                const queue = [...options.pageEntryIds];
                for (const id of queue) {
                    options.pageModules.add(id);
                }
                for (let index = 0; index < queue.length; index += 1) {
                    const info = this.getModuleInfo(nth(queue, index));
                    if (info === null) {
                        continue;
                    }
                    for (const next of [...info.importedIds, ...info.dynamicallyImportedIds]) {
                        if (!options.pageModules.has(next)) {
                            options.pageModules.add(next);
                            queue.push(next);
                        }
                    }
                }
            },
            async resolveId(specifier, importer) {
                // keep an entry as it is
                if (importer === undefined) {
                    return { id: specifier };
                }

                // import an app's package module beside its chunks
                if (options.installed.has(specifier)) {
                    return {
                        id: `./${PackageModule.file(PackageModule.id(specifier))}`,
                        external: true,
                        moduleSideEffects: false,
                    };
                }
                // keep the host's modules external
                else if (options.isExternal(specifier)) {
                    return { id: specifier, external: true, moduleSideEffects: true };
                }

                // resolve through the images
                const resolved = resolution.resolve(specifier, BuildLink.#url(importer));
                const isProvided =
                    isRuntimeModule(specifier, options.runtime) || isHostModule(specifier);
                if (resolved === undefined && !isProvided) {
                    throw BuildError.of(
                        "DEPENDENCY_INVALID",
                        `import '${specifier}' of '${importer}' is invalid: missing from the image`,
                    );
                }

                // give exposures an entry chunk
                const isExposed =
                    resolved !== undefined &&
                    (await options.isExposed(specifier, BuildLink.#url(importer), resolved));
                if (isExposed) {
                    const previous = options.exposures.get(specifier);
                    if (previous !== undefined && previous !== resolved) {
                        throw BuildError.of(
                            "DEPENDENCY_INVALID",
                            `import '${specifier}' of '${importer}' is invalid: it resolves to '${resolved}', elsewhere to '${previous}'`,
                        );
                    }
                    options.exposures.set(specifier, resolved);
                    if (!options.named.has(resolved) && !exposed.has(resolved)) {
                        exposed.add(resolved);
                        this.emitFile({ type: "chunk", id: BuildLink.#id(resolved) });
                    }
                }

                // mark external and pure modules
                return resolved === undefined
                    ? { id: specifier, external: true, moduleSideEffects: true }
                    : {
                          id: BuildLink.#id(resolved),
                          moduleSideEffects:
                              !PackageModule.isSpecifier(specifier) &&
                              (await reading.hasSideEffects(resolved)),
                      };
            },
            async load(loaded) {
                // load a stylesheet as an empty module
                const id = BuildLink.#url(loaded);
                if (id.endsWith(STYLESHEET_SUFFIX)) {
                    return { code: "", moduleType: "js", moduleSideEffects: false };
                }

                // load a module's code and map as an ES module
                const code = present(await reading.load(id), `module '${id}' of the image`);
                const map = await reading.map(id);

                return { code, moduleType: "js", ...(map === undefined ? {} : { map }) };
            },
            async transform(code, loaded) {
                // address referenced files once as URL expressions
                const emit = async (url: string) => {
                    // tell modules from files
                    const isModule =
                        resolution.locate(url) !== undefined &&
                        (await reading.load(url)) !== undefined;
                    if (isModule) {
                        const reference =
                            emitted.get(url) ??
                            this.emitFile({ type: "chunk", id: BuildLink.#id(url) });
                        emitted.set(url, reference);

                        return `import.meta.ROLLUP_FILE_URL_${reference}`;
                    }

                    // address a published asset by its name, beside the chunks
                    const located = resolution.locate(url);
                    const name =
                        located === undefined
                            ? undefined
                            : await options.published(located.build, located.path);
                    if (name !== undefined) {
                        const path = JSON.stringify(`${PUBLISHED_URL}${name}`);

                        return `new URL(${path}, import.meta.url).href`;
                    }

                    // copy another file with its directory
                    for (const file of await reading.directory(url)) {
                        const source = emitted.has(file) ? undefined : await reading.asset(file);
                        if (source !== undefined) {
                            const copied = present(resolution.locate(file), `file '${file}'`);
                            const fileName = options.asset(copied.build, copied.path);
                            emitted.set(file, this.emitFile({ type: "asset", fileName, source }));
                        }
                    }
                    const reference = emitted.get(url);

                    return reference === undefined
                        ? undefined
                        : `import.meta.ROLLUP_FILE_URL_${reference}`;
                };

                return await relocated(code, BuildLink.#url(loaded), emit);
            },
        };
    }

    /** Map a module URL to a bundler id. */
    static #id(url: string): string {
        return url.endsWith(".cjs") ? `${url}${MODULE_SUFFIX}` : url;
    }

    /** Read the module URL of a bundler id. */
    static #url(id: string): string {
        return id.endsWith(`.cjs${MODULE_SUFFIX}`) ? id.slice(0, -MODULE_SUFFIX.length) : id;
    }
}

/** The image file reads of a link. */
interface ModuleReading {
    /** Read a module's code. */
    readonly load: (url: string) => Promise<string | undefined>;
    /** Read a module's source map. */
    readonly map: (url: string) => Promise<string | undefined>;
    /** List a compiled directory's files, else the file. */
    readonly directory: (url: string) => Promise<string[]>;
    /** Read a file. */
    readonly asset: (url: string) => Promise<Uint8Array<ArrayBuffer> | undefined>;
    /** Report whether a module has side effects. */
    readonly hasSideEffects: (url: string) => Promise<boolean>;
}

/** List a statement's imported names. */
function statementNames(statement: string): string[] {
    // parse the statement alone
    const [node] = parseSync("statement.js", statement, { lang: "js", sourceType: "module" })
        .program.body;

    // take each imported name
    if (node?.type === "ImportDeclaration") {
        return (node.specifiers ?? []).map((specifier) =>
            specifier.type === "ImportSpecifier"
                ? exportName(specifier.imported)
                : specifier.type === "ImportDefaultSpecifier"
                  ? "default"
                  : WHOLE_MODULE,
        );
    } else if (node?.type === "ExportNamedDeclaration") {
        return node.specifiers.map((specifier) => exportName(specifier.local));
    }

    return [WHOLE_MODULE];
}

/** Rewrite a module's file URLs. */
async function relocated(
    code: string,
    url: string,
    emit: (url: string) => Promise<string | undefined>,
): Promise<{ readonly code: string; readonly map: SourceMap } | null> {
    // leave a module without `import.meta`
    if (!code.includes("import.meta")) {
        return null;
    }

    // find each `new URL("…", import.meta.url)` and each file Vite preloads before a dynamic import
    const parsed = parseSync(url, code, { lang: "js", sourceType: "module" });
    const named: {
        readonly start: number;
        readonly end: number;
        readonly target: string;
        readonly isPreload: boolean;
    }[] = [];
    const pending: ESTree.Node[] = [parsed.program];
    for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
        // read the URL literal
        const [first, second] = node.type === "NewExpression" ? node.arguments : [];
        const literal =
            first?.type === "Literal" && typeof first.value === "string"
                ? first.value
                : first?.type === "TemplateLiteral" && first.expressions.length === 0
                  ? first.quasis[0]?.value.cooked
                  : undefined;
        // read the base, a string of the module's URL
        const left = second?.type === "BinaryExpression" ? second.left : undefined;
        const isEmpty =
            (left?.type === "Literal" && left.value === "") ||
            (left?.type === "TemplateLiteral" && left.quasis[0]?.value.cooked === "");
        const isString =
            second?.type === "BinaryExpression" &&
            second.operator === "+" &&
            isEmpty &&
            (left?.type !== "TemplateLiteral" || left.expressions.length === 0);
        const base = isString ? second.right : second;
        const isNamed =
            node.type === "NewExpression" &&
            node.callee.type === "Identifier" &&
            node.callee.name === "URL" &&
            typeof literal === "string" &&
            base?.type === "MemberExpression" &&
            base.object.type === "MetaProperty" &&
            base.property.type === "Identifier" &&
            base.property.name === "url";

        // read the files of Vite's preload list, relative to the module
        const isPreloads =
            node.type === "VariableDeclarator" &&
            node.id.type === "Identifier" &&
            node.id.name === PRELOADS;

        // collect the files
        if (isNamed && typeof literal === "string") {
            const target = new URL(literal, `file://${url}`).pathname;
            named.push({ start: node.start, end: node.end, target, isPreload: false });
        }
        // collect the preloaded files
        else if (isPreloads) {
            for (const file of strings(node)) {
                const target = new URL(file.value, `file://${url}`).pathname;
                named.push({ start: file.start, end: file.end, target, isPreload: true });
            }
        }
        // look below
        else {
            pending.push(...children(node));
        }
    }

    // skip a module without file URLs
    if (named.length === 0) {
        return null;
    }

    // emit files, rewrite URLs
    const edited = new MagicString(code);
    for (const each of named) {
        const located = await emit(each.target);
        if (located !== undefined) {
            edited.overwrite(
                each.start,
                each.end,
                each.isPreload ? located : `new URL(${located})`,
            );
        }
    }

    return { code: edited.toString(), map: edited.generateMap({ hires: true }) };
}

/** Read the name an import or export clause gives. */
function exportName(name: ESTree.ModuleExportName): string {
    return name.type === "Identifier" ? name.name : name.value;
}

/** List the string literals below a node. */
function strings(node: ESTree.Node): ESTree.StringLiteral[] {
    // walk the node's tree, taking each string literal
    const literals: ESTree.StringLiteral[] = [];
    const pending = [node];
    for (let each = pending.pop(); each !== undefined; each = pending.pop()) {
        if (each.type === "Literal" && typeof each.value === "string") {
            literals.push(each);
        } else {
            pending.push(...children(each));
        }
    }

    return literals;
}
