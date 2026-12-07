import { posix } from "node:path";
import MagicString, { type SourceMap } from "magic-string";
import { type ESTree, parseSync } from "rolldown/utils";
import { type OutputChunk, type Plugin, rolldown } from "rolldown";
import { DependencyName, PackageModule, SideEffects } from "@destack/package";
import { DESTACK_MODULE_SCHEME, isHostModule } from "@destack/package/build";
import {
    BuildImage,
    BuildManifest,
    ImportMap,
    MODULE_TYPE,
    ModuleResolution,
    PackageOutput,
    parseImports,
    type BuildReader,
} from "@destack/package/manifest";
import { children } from "@destack/package/vite";
import { canonicalize, Digest, present } from "@destack/schema";
import { BuildError } from "../error/index.ts";
import type { BuildStore } from "../store/store.ts";
import { Bundle, BUNDLE_FORMAT, WHOLE_MODULE } from "./bundle.ts";

/** The URL prefixes of builds and modules. */
const PREFIXES = { builds: "/.destack/build/", modules: "/.destack/module/" };

/** A build's URL in an import map, by the build's digest. */
const BUILD_URL = /\/\.destack\/build\/(?<digest>[0-9a-f]{64})\//gu;

/** The directory of a bundle's assets, beside its chunks. */
const ASSET_DIRECTORY = "asset";

/** The bundler id suffix for `.cjs` modules, which npm builds ship as ES modules. */
const MODULE_SUFFIX = ".mjs";

/** The suffix of a stylesheet's path. */
const STYLESHEET_SUFFIX = ".css";

/** The linker of browser code into bundles. */
export class Linker {
    /** The store. */
    readonly #store: BuildStore;

    /** Link in a store. */
    constructor(store: BuildStore) {
        this.#store = store;
    }

    /** Link images over lower bundles once. */
    async link(images: readonly Digest[], below: readonly Bundle[]): Promise<Bundle> {
        const store = this.#store;

        return await store.scope.span("destack.build.link", {}, async (span) => {
            // reuse the images' bundle
            const digests = below.map((bundle) => bundle.digest);
            const attached = await Bundle.find(images, digests, store);
            if (attached !== undefined) {
                span.setAttributes({ "destack.build.link.cache": "attached" });

                return attached;
            }

            // reuse a bundle of the same browser code, bound to these images
            const link = await store.scope.span("destack.build.link.open", {}, () =>
                Link.open(images, below, store),
            );
            const key = await link.key();
            span.setAttributes({ "destack.build.link.key": key });
            const cached = await Bundle.cached(key, images, store);
            if (cached !== undefined) {
                await cached.attach(store);
                span.setAttributes({ "destack.build.link.cache": "cached" });

                return cached;
            }

            // link, attach and cache it
            const bundle = await link.bundle();
            await store.scope.span("destack.build.link.attach", {}, async () => {
                await bundle.attach(store);
                await bundle.cache(key, store);
            });
            span.setAttributes({ "destack.build.link.cache": "linked" });

            return bundle;
        });
    }

    /** Relink a bundle over other lower bundles. */
    async relink(bundle: Bundle, below: readonly Bundle[]): Promise<Bundle> {
        const relinked = await bundle.relink(below, this.#store.environment.crypto);
        await relinked.attach(this.#store);

        return relinked;
    }
}

/** One link of some images over lower bundles. */
class Link {
    /** The store. */
    readonly store: BuildStore;
    /** The images it links. */
    readonly images: readonly Digest[];
    /** The bundles below. */
    readonly below: readonly Bundle[];
    /** The roots of the images. */
    readonly roots: readonly BuildManifest[];
    /** The images with browser outputs. */
    readonly browser: readonly BuildImage[];
    /** Their merged import map. */
    readonly map: ImportMap;
    /** Each build's id: the digest of its browser code. */
    readonly #ids: ReadonlyMap<Digest, Digest>;

    /** Keep a link's images and what it reads of them. */
    private constructor(
        store: BuildStore,
        images: readonly Digest[],
        below: readonly Bundle[],
        roots: readonly BuildManifest[],
        browser: readonly BuildImage[],
        map: ImportMap,
        ids: ReadonlyMap<Digest, Digest>,
    ) {
        // keep the fields
        this.store = store;
        this.images = images;
        this.below = below;
        this.roots = roots;
        this.browser = browser;
        this.map = map;
        this.#ids = ids;
    }

    /** Open a link of some images over lower bundles: their roots, import map and build ids. */
    static async open(
        images: readonly Digest[],
        below: readonly Bundle[],
        store: BuildStore,
    ): Promise<Link> {
        // read the roots and their builtins
        const read = (digest: Digest) => store.get(digest);
        const values = await Promise.all(images.map((image) => store.image(image)));
        const roots = await Promise.all(values.map((value) => read(value.root)));
        const browser = values.filter(
            (_, index) => BuildManifest.outputs(found(roots, index), "browser").length > 0,
        );
        const linked = new Map(
            values.flatMap((value, index) => {
                const root = found(roots, index);

                return root.role === "builtin"
                    ? [[BuildManifest.package(root).name, value] as const]
                    : [];
            }),
        );

        // resolve the modules in one map
        const maps = await Promise.all(
            browser.map((value) =>
                BuildImage.scope(value, "browser", PREFIXES.builds, linked, read),
            ),
        );

        // take each build's id
        const map = ImportMap.merge(maps);
        const builds = new Set([
            ...browser.map((value) => value.root),
            ...[...canonicalize(map).matchAll(BUILD_URL)].map((match) =>
                Digest.parse(present(match.groups?.["digest"], "a build")),
            ),
        ]);
        const ids = new Map(
            await Promise.all(
                [...builds].map(async (build) => [build, await Link.#code(build, store)] as const),
            ),
        );

        return new Link(store, images, below, roots, browser, map, ids);
    }

    /** Read a build's manifest. */
    read(build: Digest): Promise<BuildManifest> {
        return this.store.get(build);
    }

    /** Read a build's id. */
    id(build: Digest): Digest {
        return present(this.#ids.get(build), `build '${build}'`);
    }

    /** Digest a build's browser code: its package, browser outputs, their files and source maps. */
    static async #code(build: Digest, store: BuildStore): Promise<Digest> {
        // read the browser outputs
        const reader = await store.contents(build);
        const root = reader.manifest;
        const outputs = Object.entries(root.outputs).filter(
            ([, output]) => output.runtime === "browser",
        );

        // digest them with their files and source maps
        const code = {
            package: root.package.name,
            isPackage: BuildManifest.isPackage(root),
            role: root.role,
            sideEffects: root.sideEffects,
            outputs: await Promise.all(
                outputs.map(async ([name, output]) => ({
                    output,
                    loaded: present(root.lists.outputs[name], `output '${name}'`).digest,
                    maps: (await reader.maps(name)).map((file) => file.digest),
                })),
            ),
        };

        return await Digest.json(code, store.environment.crypto);
    }

    /** Digest what a link reads: the roots and import map, each build by its id. */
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
            browser: this.browser.map((value) => renamed(`${PREFIXES.builds}${value.root}/`)),
            imports: targets(this.map.imports),
            scopes: Object.fromEntries(
                Object.entries(this.map.scopes).map(([prefix, each]) => [
                    renamed(prefix),
                    targets(each),
                ]),
            ),
        };

        // digest it over the bundles below
        const below = this.below.map((bundle) => bundle.digest);

        return await Digest.json(
            { format: BUNDLE_FORMAT, below, read },
            this.store.environment.crypto,
        );
    }

    /** Bundle the images' browser code. */
    async bundle(): Promise<Bundle> {
        // link images without browser code into an empty bundle
        const { store, images, below, roots, browser, map } = this;
        const read = (digest: Digest) => this.read(digest);
        const { crypto } = store.environment;
        if (browser.length === 0) {
            const digests = below.map((bundle) => bundle.digest);
            const empty = {
                chunks: new Map(),
                exports: new Map(),
                imports: new Map(),
                assets: new Map(),
            };

            return await Bundle.of({ images, below: digests, ...empty }, crypto);
        }

        // resolve the modules
        const resolution = await store.scope.span("destack.build.link.resolve", {}, () =>
            ModuleResolution.of(
                map,
                present(browser[0], "an image with a browser output").root,
                PREFIXES,
                read,
                async (build) => this.id(build),
                crypto,
            ),
        );

        // export the specifiers and pages
        const entries = new Map(
            Object.entries(map.imports).map(([specifier, target]) => {
                const [build = "", ...path] = target.slice(PREFIXES.builds.length).split("/");

                return [specifier, resolution.url(Digest.parse(build), path.join("/"))] as const;
            }),
        );
        for (const value of browser) {
            const root = await read(value.root);
            const { name } = BuildManifest.package(root);
            for (const output of BuildManifest.outputs(root, "browser")) {
                for (const path of PackageOutput.pages(output).flatMap((page) => page.paths)) {
                    // refuse a duplicate key
                    const key = Bundle.path(name, path);
                    const url = resolution.url(value.root, path);
                    if ((entries.get(key) ?? url) !== url) {
                        throw BuildError.of(
                            "LINK_INVALID",
                            `bundle of '${name}' is invalid: '${key}' is two modules`,
                        );
                    }
                    entries.set(key, url);
                }
            }
        }

        // leave the apps' package modules external
        const installed = new Set(
            roots.flatMap((root) =>
                root.role === "app"
                    ? [PackageModule.specifier(BuildManifest.package(root).id)]
                    : [],
            ),
        );

        return await this.#bundle(resolution, entries, installed, Link.#reading(resolution, store));
    }

    /** Bundle the entries. */
    async #bundle(
        resolution: ModuleResolution,
        entries: ReadonlyMap<string, string>,
        installed: ReadonlySet<string>,
        reading: ModuleReading,
    ): Promise<Bundle> {
        // leave lower bundles' specifiers external
        const { images, below, store } = this;
        const { scope } = store;
        const { crypto } = store.environment;
        const exported = Bundle.exported(below);
        const packages = new Set(
            [...exported.keys()].map((specifier) => DependencyName.of(specifier)),
        );
        const isExternal = (specifier: string) => {
            if (installed.has(specifier) || exported.has(specifier)) {
                return true;
            } else if (isBareSpecifier(specifier) && packages.has(DependencyName.of(specifier))) {
                throw BuildError.of(
                    "LINK_INVALID",
                    `import '${specifier}' is invalid: the bundles below do not export it`,
                );
            }

            return false;
        };

        // expose the platform packages' bare imports
        const isExposed = async (specifier: string, importer: string) => {
            if (below.length > 0 || !isBareSpecifier(specifier)) {
                return false;
            }
            const located = present(resolution.locate(importer), `module '${importer}'`);

            return BuildManifest.isPackage(await this.read(located.build));
        };

        // key npm specifiers by version
        const keyOf = async (specifier: string, resolved: string) => {
            // read the specifier's build
            const { build } = present(resolution.locate(resolved), `module '${resolved}'`);
            const manifest = await this.read(build);

            // keep a package specifier
            if (BuildManifest.isPackage(manifest)) {
                return specifier;
            }
            const { name, version } = manifest.package;

            return `${name}@${version}${specifier.slice(DependencyName.of(specifier).length)}`;
        };

        // bundle the entries minified
        const named = new Map(
            [...new Set(entries.values())].map((url, index) => [url, `entry-${index}.js`] as const),
        );
        const exposures = new Map<string, string>();
        const build = await rolldown({
            input: Object.fromEntries(
                [...named].map(([url, path]) => [path.slice(0, -3), Link.#id(url)]),
            ),
            platform: "browser",
            logLevel: "silent",
            preserveEntrySignatures: "strict",
            plugins: [
                Link.#plugin(resolution, reading, {
                    isExternal,
                    isExposed,
                    key: keyOf,
                    named,
                    exposures,
                }),
            ],
        });
        try {
            const generated = await scope.span("destack.build.link.rolldown", {}, () =>
                build.generate({
                    format: "esm",
                    minify: true,
                    sourcemap: true,
                    entryFileNames: (chunk) =>
                        (chunk.facadeModuleId === null
                            ? undefined
                            : named.get(Link.#url(chunk.facadeModuleId))) ?? "[hash].js",
                    chunkFileNames: "[hash].js",
                    assetFileNames: `${ASSET_DIRECTORY}/[name]-[hash][extname]`,
                }),
            );
            const outputs = generated.output.filter((file) => file.type === "chunk");

            // digest the chunks
            const digested = await scope.span("destack.build.link.address", {}, () =>
                Bundle.address(
                    outputs.map((chunk) => ({
                        fileName: chunk.fileName,
                        code: chunk.code,
                        map: chunk.map?.toString(),
                    })),
                    (specifier) => exported.get(specifier)?.chunk,
                    crypto,
                ),
            );

            // export each entry from its chunk
            const byModule = new Map(
                outputs.flatMap((chunk) =>
                    chunk.facadeModuleId === null
                        ? []
                        : [[Link.#url(chunk.facadeModuleId), chunk] as const],
                ),
            );
            const provided = new Set(below.flatMap((bundle) => [...bundle.assets.keys()]));
            const copied = new Map<string, Uint8Array<ArrayBuffer>>();
            const exports = new Map(
                await scope.span("destack.build.link.styles", {}, () =>
                    Promise.all(
                        [...entries, ...exposures].map(async ([key, url]) => {
                            // take the chunk and stylesheets
                            const chunk = present(byModule.get(url), `the entry chunk of '${key}'`);
                            const digest = present(
                                digested.get(chunk.fileName),
                                `chunk '${chunk.fileName}'`,
                            ).digest;
                            const stylesheets = await this.#styles(
                                url,
                                resolution,
                                reading,
                                provided,
                                copied,
                            );

                            return [
                                key,
                                { chunk: digest, names: chunk.exports.toSorted(), stylesheets },
                            ] as const;
                        }),
                    ),
                ),
            );

            // record the lower imports
            const imports = new Map<
                string,
                { readonly chunk: Digest; readonly names: readonly string[] }
            >();
            for (const [specifier, names] of await Link.#imported(outputs, exported)) {
                const target = Bundle.resolve(exported, specifier, names, "the images");
                imports.set(specifier, { chunk: target.chunk, names });
            }

            // collect the assets
            const assets = new Map([
                ...copied,
                ...generated.output.flatMap((file) =>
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
                ),
            ]);

            return await Bundle.of(
                {
                    images,
                    below: below.map((bundle) => bundle.digest),
                    chunks: Bundle.chunked(digested),
                    exports,
                    imports,
                    assets,
                },
                crypto,
            );
        } finally {
            await build.close();
        }
    }

    /** List an entry's stylesheets. */
    async #styles(
        url: string,
        resolution: ModuleResolution,
        reading: ModuleReading,
        provided: ReadonlySet<string>,
        copied: Map<string, Uint8Array<ArrayBuffer>>,
    ): Promise<string[]> {
        // take the entry's stylesheets
        const { build, path } = present(resolution.locate(url), `module '${url}'`);
        const outputs = BuildManifest.outputs(await this.read(build), "browser");
        const own = path.endsWith(STYLESHEET_SUFFIX)
            ? [path]
            : outputs.flatMap((output) => [
                  ...Object.values(output.exports)
                      .filter((exported) => exported.path === path)
                      .flatMap((exported) => exported.stylesheets),
                  ...[
                      ...Object.values(output.views),
                      ...(output.preview === undefined ? [] : [output.preview]),
                  ]
                      .filter((page) => page.entrypoint === path)
                      .flatMap((page) => page.stylesheets),
              ]);

        // add the reached builds' stylesheets
        // TODO #Incomplete: resolve a stylesheet's `@import` of a bare specifier to its copy
        const links = await resolution.links(url, reading.load);
        const stylesheets = [
            ...new Set([...own.map((each) => resolution.url(build, each)), ...links.stylesheets]),
        ];
        const paths: string[] = [];
        for (const file of [...stylesheets, ...links.assets]) {
            // copy files the lower bundles lack
            const located = present(resolution.locate(file), `file '${file}'`);
            const copy = `${ASSET_DIRECTORY}/${this.id(located.build)}/${located.path}`;
            if (!provided.has(copy) && !copied.has(copy)) {
                copied.set(copy, present(await reading.asset(file), `file '${file}'`));
            }

            // list each stylesheet
            if (stylesheets.includes(file)) {
                paths.push(copy);
            }
        }

        return paths;
    }

    /** Collect the names imported from lower bundles. */
    static async #imported(
        outputs: readonly OutputChunk[],
        exported: ReadonlyMap<string, unknown>,
    ): Promise<Map<string, string[]>> {
        const names = new Map<string, Set<string>>();
        for (const chunk of outputs) {
            const [imports] = await parseImports(chunk.code);
            for (const imported of imports) {
                // take a lower import's names
                const { specifier } = imported;
                if (typeof specifier !== "string" || !exported.has(specifier)) {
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
            readonly isExternal: (specifier: string) => boolean;
            readonly isExposed: (specifier: string, importer: string) => Promise<boolean>;
            readonly key: (specifier: string, resolved: string) => Promise<string>;
            readonly named: ReadonlyMap<string, string>;
            readonly exposures: Map<string, string>;
        },
    ): Plugin {
        const emitted = new Map<string, string>();
        const exposed = new Set<string>();

        return {
            name: "@destack/build/bundle",
            async resolveId(specifier, importer) {
                // keep an entry as it is
                if (importer === undefined) {
                    return { id: specifier };
                }

                // keep provided specifiers external
                if (options.isExternal(specifier)) {
                    return {
                        id: specifier,
                        external: true,
                        moduleSideEffects: !PackageModule.isSpecifier(specifier),
                    };
                }

                // resolve through the images
                const resolved = resolution.resolve(specifier, Link.#url(importer));
                const isProvided =
                    specifier.startsWith(DESTACK_MODULE_SCHEME) || isHostModule(specifier);
                if (resolved === undefined && !isProvided) {
                    throw BuildError.of(
                        "DEPENDENCY_INVALID",
                        `import '${specifier}' of '${importer}' is invalid: missing from the image`,
                    );
                }

                // keep a lower npm release external
                const key =
                    resolved !== undefined && isBareSpecifier(specifier)
                        ? await options.key(specifier, resolved)
                        : specifier;
                if (key !== specifier && options.isExternal(key)) {
                    return { id: key, external: true, moduleSideEffects: true };
                }

                // give exposures an entry chunk
                const isExposed =
                    resolved !== undefined &&
                    (await options.isExposed(specifier, Link.#url(importer)));
                if (isExposed) {
                    const previous = options.exposures.get(key);
                    if (previous !== undefined && previous !== resolved) {
                        throw BuildError.of(
                            "DEPENDENCY_INVALID",
                            `import '${specifier}' of '${importer}' is invalid: '${key}' resolves to '${resolved}', elsewhere to '${previous}'`,
                        );
                    }
                    options.exposures.set(key, resolved);
                    if (!options.named.has(resolved) && !exposed.has(resolved)) {
                        exposed.add(resolved);
                        this.emitFile({ type: "chunk", id: Link.#id(resolved) });
                    }
                }

                // mark external and pure modules
                return resolved === undefined
                    ? { id: specifier, external: true, moduleSideEffects: true }
                    : {
                          id: Link.#id(resolved),
                          moduleSideEffects:
                              !PackageModule.isSpecifier(specifier) &&
                              (await reading.hasSideEffects(resolved)),
                      };
            },
            async load(loaded) {
                // load a stylesheet as an empty module
                const id = Link.#url(loaded);
                if (id.endsWith(STYLESHEET_SUFFIX)) {
                    return { code: "", moduleType: "js", moduleSideEffects: false };
                }

                // load a module's code and map as an ES module
                const code = present(await reading.load(id), `module '${id}' of the image`);
                const map = await reading.map(id);

                return { code, moduleType: "js", ...(map === undefined ? {} : { map }) };
            },
            async transform(code, loaded) {
                // emit referenced files once
                const emit = async (url: string) => {
                    // tell modules from files
                    const isModule =
                        resolution.locate(url) !== undefined &&
                        (await reading.load(url)) !== undefined;
                    const source = isModule ? undefined : await reading.asset(url);
                    const reference =
                        emitted.get(url) ??
                        (isModule
                            ? this.emitFile({ type: "chunk", id: Link.#id(url) })
                            : source === undefined
                              ? undefined
                              : this.emitFile({
                                    type: "asset",
                                    name: posix.basename(url),
                                    source,
                                }));
                    if (reference !== undefined) {
                        emitted.set(url, reference);
                    }

                    return reference;
                };

                return await relocated(code, Link.#url(loaded), emit);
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
    /** Read a file. */
    readonly asset: (url: string) => Promise<Uint8Array<ArrayBuffer> | undefined>;
    /** Report whether a module has side effects. */
    readonly hasSideEffects: (url: string) => Promise<boolean>;
}

/** Read an item of a list that a parallel list matches. */
function found<Item>(items: readonly Item[], index: number): Item {
    return present(items[index], `item ${index}`);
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

    // find each `new URL("…", import.meta.url)`
    const parsed = parseSync(url, code, { lang: "js", sourceType: "module" });
    const named: { readonly start: number; readonly end: number; readonly target: string }[] = [];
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
        const isNamed =
            node.type === "NewExpression" &&
            node.callee.type === "Identifier" &&
            node.callee.name === "URL" &&
            typeof literal === "string" &&
            second?.type === "MemberExpression" &&
            second.object.type === "MetaProperty" &&
            second.property.type === "Identifier" &&
            second.property.name === "url";

        // collect the files
        if (isNamed && typeof literal === "string") {
            const target = new URL(literal, `file://${url}`).pathname;
            named.push({ start: node.start, end: node.end, target });
        } else {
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
        const reference = await emit(each.target);
        if (reference !== undefined) {
            edited.overwrite(
                each.start,
                each.end,
                `new URL(import.meta.ROLLUP_FILE_URL_${reference})`,
            );
        }
    }

    return { code: edited.toString(), map: edited.generateMap({ hires: true }) };
}

/** Report whether a specifier names a package, not a path. */
function isBareSpecifier(specifier: string): boolean {
    return !specifier.startsWith(".") && !specifier.startsWith("/");
}

/** Read the name an import or export clause gives. */
function exportName(name: ESTree.ModuleExportName): string {
    return name.type === "Identifier" ? name.name : name.value;
}
