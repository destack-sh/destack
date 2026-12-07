import { PackageModule } from "@destack/package";
import { posix } from "node:path";
import MagicString, { type SourceMap } from "magic-string";
import { type ESTree, parseSync } from "rolldown/utils";
import { type Plugin, rolldown } from "rolldown";
import { Digest, present, Version } from "@destack/schema";
import {
    BuildImage,
    BuildListCache,
    BuildReader,
    MODULE_TYPE,
    ModuleResolution,
    BuildManifest,
    type PackageOutput,
    parseImports,
} from "@destack/package/manifest";
import { children } from "@destack/package/vite";
import { DependencyName, SideEffects } from "@destack/package";
import { DESTACK_MODULE_SCHEME, isHostModule } from "@destack/package/build";
import { BuildError } from "../error/index.ts";
import { type Span, TelemetryScope } from "@destack/telemetry";
import { COMPILER_VERSION } from "../cache/fingerprint.ts";
import { BuildDirectory } from "../build/directory.ts";
import type { LocalBuildStore } from "../store/local.ts";

/** The suffix of a `.cjs` module's bundler id, since npm builds ship ES modules under `.cjs`. */
const MODULE_SUFFIX = ".mjs";

/** The format of a link's cache entry, bumped whenever linking changes. */
const LINK_FORMAT = 19;

/** The directory of a bundle's assets, below its browser output's. */
const ASSET_DIRECTORY = "asset";

/** The directory of a bundle's shared chunks, below its browser output's. */
const SHARED_DIRECTORY = "shared";

/** The URL prefixes of an image's builds and modules, as an origin serves them. */
const PREFIXES = { builds: "/.destack/build/", modules: "/.destack/module/" };

/** How a bundle reads modules and where it writes chunks. */
export interface BuildLinkOptions {
    /** The specifier of the root package's module, which each of its releases answers. */
    readonly package: string;
    /** The directory of the bundle's chunks. */
    readonly directory: string;
    /** Whether the chunks are minified, as a release's are. */
    readonly isMinified: boolean;
    /** Read a module's code by its URL, absent for a URL outside the image. */
    readonly load: (url: string) => Promise<string | undefined>;
    /** Read a module's source map by its URL, absent for a module without one. */
    readonly map: (url: string) => Promise<string | undefined>;
    /** Read a file a module refers to by URL, absent for a file outside the image. */
    readonly asset: (url: string) => Promise<Uint8Array<ArrayBuffer> | undefined>;
    /** Report whether a module runs code on import, as its build's manifest declares. */
    readonly hasSideEffects: (url: string) => Promise<boolean>;
}

/** A chunk of a bundle. */
export interface BundleChunk {
    /** The chunk's path below the bundle. */
    readonly path: string;
    /** The chunk's code. */
    readonly code: string;
    /** The chunk's source map, absent for an empty chunk. */
    readonly map: string | undefined;
    /** The chunks and external specifiers it imports statically. */
    readonly imports: readonly string[];
    /** The chunks and external specifiers it imports dynamically. */
    readonly dynamicImports: readonly string[];
}

/** The files of a bundle's entries: each entry's own, and the copies of other builds' ones. */
export interface BundleFiles {
    /** The stylesheets and assets of other builds, copied beside the chunks. */
    readonly assets: readonly BundleAsset[];
    /** The stylesheets and assets each export and view entry reaches, by its emitted file. */
    readonly entries: ReadonlyMap<string, { stylesheets: string[]; assets: string[] }>;
}

/** A file a bundle emits beside its chunks. */
export interface BundleAsset {
    /** The asset's path below the bundle. */
    readonly path: string;
    /** The asset's bytes. */
    readonly source: Uint8Array<ArrayBuffer>;
}

/** An image's modules bundled from entries, with a chunk per entry and shared chunks. */
export class BuildLink {
    /** The chunks, entries among them. */
    readonly chunks: readonly BundleChunk[];
    /** The files the chunks refer to by URL. */
    readonly assets: readonly BundleAsset[];
    /** The builds whose code the chunks contain. */
    readonly builds: ReadonlySet<Digest>;

    /** Store a bundle's chunks, assets and builds. */
    private constructor(
        chunks: readonly BundleChunk[],
        assets: readonly BundleAsset[],
        builds: ReadonlySet<Digest>,
    ) {
        this.chunks = chunks;
        this.assets = assets;
        this.builds = builds;
    }

    /** Bundle an image's modules from entry URLs. */
    static async of(
        resolution: ModuleResolution,
        entries: readonly string[],
        options: BuildLinkOptions,
    ): Promise<BuildLink> {
        // map each entry to its path within its build
        const pathOf = (url: string) => present(resolution.locate(url), `module '${url}'`).path;
        const named = new Map(entries.map((url) => [url, pathOf(url)]));

        // bundle the entries, minified for a release
        const build = await rolldown({
            input: Object.fromEntries([...named].map(([url, path]) => [path, BuildLink.#id(url)])),
            platform: "browser",
            logLevel: "silent",
            plugins: [BuildLink.#plugin(resolution, options)],
        });
        try {
            const generated = await build.generate({
                format: "esm",
                minify: options.isMinified,
                sourcemap: true,
                entryFileNames: (chunk) =>
                    present(
                        named.get(
                            BuildLink.#url(present(chunk.facadeModuleId, "the entry's module")),
                        ),
                        "the entry's path",
                    ),
                chunkFileNames: `${options.directory}/${SHARED_DIRECTORY}/[hash].js`,
                assetFileNames: `${options.directory}/${ASSET_DIRECTORY}/[name]-[hash][extname]`,
            });

            // keep the imports each chunk's code still has
            const outputs = generated.output.filter((file) => file.type === "chunk");
            const paths = new Set(outputs.map((chunk) => chunk.fileName));
            const chunks = await Promise.all(
                outputs.map(async (chunk) => {
                    const [parsed] = await parseImports(chunk.code);
                    const kept = new Set(parsed.map((imported) => imported.specifier));

                    return {
                        path: chunk.fileName,
                        code: chunk.code,
                        map: chunk.map?.toString(),
                        imports: chunk.imports.filter((each) => paths.has(each) || kept.has(each)),
                        dynamicImports: chunk.dynamicImports,
                    };
                }),
            );

            const assets = generated.output
                .filter((file) => file.type === "asset")
                .map((asset) => ({
                    path: asset.fileName,
                    source:
                        typeof asset.source === "string"
                            ? new TextEncoder().encode(asset.source)
                            : Uint8Array.from(asset.source),
                }));

            // collect the builds with code in a chunk
            const builds = new Set(
                outputs.flatMap((chunk) =>
                    Object.entries(chunk.modules).flatMap(([id, module]) => {
                        const located =
                            module.renderedLength > 0 && !id.startsWith("\0")
                                ? resolution.locate(BuildLink.#url(id))
                                : undefined;

                        return located === undefined ? [] : [located.build];
                    }),
                ),
            );

            return new BuildLink(chunks, assets, builds);
        } finally {
            await build.close();
        }
    }

    /** Link an image's browser output into its root build. */
    static async link(
        image: Digest,
        store: LocalBuildStore,
        builtins: ReadonlyMap<string, BuildImage>,
    ): Promise<Digest> {
        // link in a span
        const value = await store.image(image);
        const root = await store.contents(value.root);
        const scope = TelemetryScope.of(import.meta.destack.package, store.environment.telemetry);
        const attributes = { "destack.package.name": root.manifest.package.name };
        const linked = await scope.span(
            "destack.bundle.link",
            attributes,
            (span) => BuildLink.#link(image, value, root, store, builtins, { scope, span }),
            { level: "info" },
        );

        // give the linked root the source root's graph, unless it has one
        const bundled = (await store.image(linked)).root;
        const isCopied =
            bundled !== value.root &&
            !(await store.isIndexed(bundled)) &&
            (await store.isIndexed(value.root));
        if (isCopied) {
            await store.copyGraph(value.root, bundled);
        }

        return linked;
    }

    /** Link an image's browser output, one span per step. */
    static async #link(
        image: Digest,
        value: BuildImage,
        root: BuildReader,
        store: LocalBuildStore,
        builtins: ReadonlyMap<string, BuildImage>,
        telemetry: { readonly scope: TelemetryScope; readonly span: Span },
    ): Promise<Digest> {
        // leave an image without a browser output as it is
        const { scope, span } = telemetry;
        const [output] = BuildManifest.outputs(root.manifest, "browser");
        if (output === undefined) {
            return image;
        }

        // reuse the link of the same content, released at the root's version, as package modules carry versions
        const { crypto } = store.environment;
        const isMinified = Version.isRelease(root.manifest.package.version);
        const content = await store.identify(image);
        const builtinContents = await Promise.all(
            [...builtins.values()].map((builtin) => store.content(builtin.root)),
        );
        const key = await Digest.json(
            {
                kind: "link",
                format: LINK_FORMAT,
                compiler: COMPILER_VERSION,
                image: content,
                builtins: builtinContents.toSorted(),
                isMinified,
            },
            crypto,
        );
        const cached = await store.cache.get(key);
        span.setAttribute("destack.bundle.cached", cached?.kind === "link");
        if (cached?.kind === "link") {
            const released = await store.release(cached.manifest, {
                version: BuildManifest.package(root.manifest).version,
                destack: root.manifest.destack,
            });
            const rooted = BuildLink.#rooted(value, released, cached.imports, root.manifest);

            return await store.putImage(rooted);
        }

        // resolve the browser modules of the image and its builtins
        const read = (digest: Digest) => store.get(digest);
        const resolution = await scope.span("destack.bundle.resolve", {}, async () => {
            const map = await BuildImage.imports(
                value,
                "browser",
                PREFIXES.builds,
                builtins,
                read,
                "export",
            );

            // identify each build by its content, so the bundle is the same across releases
            return await ModuleResolution.of(
                map,
                value.root,
                PREFIXES,
                read,
                (build) => store.content(build),
                crypto,
            );
        });
        const reading = BuildLink.#reading(resolution, store);

        // bundle from the exports and views
        const paths = [
            ...Object.values(output.exports).map((exported) => exported.path),
            ...Object.values(output.views).map((view) => view.entrypoint),
        ];
        const entries = [...new Set(paths)].map((path) => resolution.url(value.root, path));

        // bundle with Rolldown as long work its world tracks, as a compile is
        const bundle = await scope.span("destack.bundle.rolldown", {}, async (bundling) => {
            const bundled = await store.environment.scheduler.run(
                () =>
                    BuildLink.of(resolution, entries, {
                        package: PackageModule.specifier(BuildManifest.package(root.manifest).id),
                        directory: output.directory,
                        isMinified,
                        ...reading,
                    }),
                { isLong: true },
            );
            bundling.setAttributes({
                "destack.bundle.modules": reading.count(),
                "destack.bundle.chunks": bundled.chunks.length,
            });

            return bundled;
        });

        // link each entry's files, its own and those of the modules bundled into it
        const files = await BuildLink.files(resolution, value.root, output, reading);

        // write the linked build and cache it with the packages its bundle imports
        const requires = await BuildLink.#ranges(value, bundle, root, store);
        const bundled = await scope.span("destack.bundle.write", {}, () =>
            BuildLink.#write(root, output, bundle, files, requires, store),
        );
        const imports = bundle.packages();
        await store.cache.set(key, { kind: "link", manifest: bundled, imports });

        return await store.putImage(BuildLink.#rooted(value, bundled, imports, root.manifest));
    }

    /** List each entry's stylesheets and assets, copying those of other builds into the bundle. */
    static async files(
        resolution: ModuleResolution,
        root: Digest,
        output: PackageOutput,
        reading: Pick<BuildLinkOptions, "load" | "asset">,
    ): Promise<BundleFiles> {
        // start each export and view entry from its own files
        const copies = new Map<string, BundleAsset>();
        const entries = new Map<string, { stylesheets: string[]; assets: string[] }>();
        const owned = [
            ...Object.values(output.exports).map((each) => [each.path, each] as const),
            ...Object.values(output.views).map(
                (view) => [view.entrypoint, { stylesheets: view.stylesheets, assets: [] }] as const,
            ),
        ];
        for (const [path, own] of owned) {
            const entry = entries.get(path) ?? { stylesheets: [], assets: [] };
            entries.set(path, {
                stylesheets: [...new Set([...entry.stylesheets, ...own.stylesheets])],
                assets: [...new Set([...entry.assets, ...own.assets])],
            });
        }

        // copy the files of other builds each entry imports, statically or on demand
        for (const [path, entry] of entries) {
            const links = await resolution.links(resolution.url(root, path), reading.load);
            for (const [urls, list] of [
                [links.stylesheets, entry.stylesheets],
                [links.assets, entry.assets],
            ] as const) {
                for (const url of urls) {
                    const copy = await BuildLink.#copy(resolution, url, output, reading);
                    copies.set(copy.path, copy);
                    list.push(copy.path);
                }
            }
        }

        return { assets: [...copies.values()], entries };
    }

    /** Copy another build's file below its build's directory, so its relative references hold. */
    static async #copy(
        resolution: ModuleResolution,
        url: string,
        output: PackageOutput,
        reading: Pick<BuildLinkOptions, "asset">,
    ): Promise<BundleAsset> {
        const { build, path } = present(resolution.locate(url), `file '${url}'`);
        const source = present(await reading.asset(url), `file '${path}' of '${build}'`);

        return { path: `${output.directory}/${ASSET_DIRECTORY}/${build}/${path}`, source };
    }

    /** Report whether a path holds a module or source map of an output. */
    static #isModule(path: string, output: PackageOutput): boolean {
        const below = `${output.directory}/`;

        return (
            path.startsWith(below) &&
            !path.startsWith(`${below}${ASSET_DIRECTORY}/`) &&
            (/\.[cm]?js$/u.test(path) || path.endsWith(".js.map"))
        );
    }

    /** Read an image's modules, source maps and files, counting the modules. */
    static #reading(
        resolution: ModuleResolution,
        store: LocalBuildStore,
    ): Omit<BuildLinkOptions, "package" | "directory" | "isMinified"> & {
        readonly count: () => number;
    } {
        // read each build of the image once
        const readers = new Map<Digest, Promise<BuildReader>>();
        const contents = (url: string) => {
            // locate the URL's build
            const located = present(resolution.locate(url), `module '${url}'`);
            const reading = readers.get(located.build) ?? store.contents(located.build);
            readers.set(located.build, reading);

            return { reading, path: located.path };
        };
        let loaded = 0;

        return {
            load: async (url) => {
                // read a module's code
                loaded += 1;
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
                // match the module's path against the build's side effects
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
            count: () => loaded,
        };
    }

    /** Root an image at its bundled build, linking the packages its bundle imports. */
    static #rooted(
        value: BuildImage,
        bundled: Digest,
        imports: readonly string[],
        manifest: BuildManifest,
    ): BuildImage {
        // link each package to its one build in the image
        const taken = BuildImage.builds(value);
        const carried: Record<string, Digest> = {};
        for (const name of imports) {
            const targets = new Set(taken.flatMap((build) => value.builds[build]?.[name] ?? []));
            if (targets.size > 1) {
                throw BuildError.of(
                    "DEPENDENCY_INVALID",
                    `dependency '${name}' of '${manifest.package.name}' is invalid: its bundle takes in builds linking ${targets.size} builds of it`,
                );
            }
            const [target] = targets;
            if (target !== undefined) {
                carried[name] = target;
            }
        }
        const rooted = BuildImage.rooted(value, bundled);
        const own = value.builds[value.root] ?? {};

        return BuildImage.of(rooted.root, {
            ...rooted.builds,
            [bundled]: { ...own, ...carried },
        });
    }

    /** Read the version ranges of the root and of its bundle's external packages. */
    static async #ranges(
        value: BuildImage,
        bundle: BuildLink,
        root: BuildReader,
        store: LocalBuildStore,
    ): Promise<Readonly<Record<string, string>>> {
        // take each external package's range from a build that requires it
        const names = bundle.packages();
        const manifests = await Promise.all(
            BuildImage.builds(value).map((digest) => store.get(digest)),
        );
        const ranges: Record<string, string> = {};
        for (const { requires } of manifests) {
            for (const name of names) {
                const range = requires[name];
                if (range !== undefined) {
                    ranges[name] ??= range;
                }
            }
        }

        return { ...ranges, ...root.manifest.requires };
    }

    /** Write a build again with its browser modules replaced by a bundle's chunks. */
    static async #write(
        root: BuildReader,
        output: PackageOutput,
        bundle: BuildLink,
        files: BundleFiles,
        requires: Readonly<Record<string, string>>,
        store: LocalBuildStore,
    ): Promise<Digest> {
        // keep every file except the output's modules and maps
        const isReplaced = (path: string) => BuildLink.#isModule(path, output);
        const { environment } = store;
        const directory = await environment.files.makeTemporaryDirectory("destack-bundle-");
        const written = new BuildDirectory(directory, environment);
        for (const file of await root.files()) {
            if (!isReplaced(file.path)) {
                written.add(file);
            }
        }

        // write the assets, chunks and exports
        const encoder = new TextEncoder();
        for (const asset of [...bundle.assets, ...files.assets]) {
            await written.write(asset.path, asset.source);
        }
        for (const chunk of bundle.chunks) {
            await written.write(chunk.path, encoder.encode(chunk.code));
            if (chunk.map !== undefined) {
                await written.write(`${chunk.path}.map`, encoder.encode(chunk.map));
            }
        }
        const exports = Object.fromEntries(
            Object.entries(output.exports).map(([name, exported]) => [
                name,
                {
                    path: exported.path,
                    imports: bundle.externals(exported.path),
                    ...present(files.entries.get(exported.path), `the files of export '${name}'`),
                },
            ]),
        );

        // finish the build with the root's lists
        const { manifest } = root;
        const views = Object.fromEntries(
            Object.entries(output.views).map(([name, view]) => [
                name,
                {
                    ...view,
                    stylesheets: present(
                        files.entries.get(view.entrypoint),
                        `the files of view '${name}'`,
                    ).stylesheets,
                },
            ]),
        );
        const outputs = Object.fromEntries(
            Object.entries(manifest.outputs).map(([name, each]) => [
                name,
                each.directory === output.directory ? { ...each, exports, views } : each,
            ]),
        );
        await written.finish({
            package: manifest.package,
            role: manifest.role,
            sideEffects: manifest.sideEffects,
            destack: manifest.destack,
            outputs,
            requires,
            sourceMaps: [
                ...(await root.sourceMaps()).filter((each) => !isReplaced(each.generated)),
                ...bundle.chunks.flatMap((chunk) =>
                    chunk.map === undefined
                        ? []
                        : [{ generated: chunk.path, map: `${chunk.path}.map` }],
                ),
            ],
            declarations: await root.declarations(),
            relationships: await root.relationships(),
            tables: await root.tables(),
        });
        // read the kept files from the stored root build
        const reader = await BuildReader.openDirectory(
            directory,
            environment.files,
            environment.crypto,
            new BuildListCache(),
            (path, signal) => root.stream(path, signal),
        );

        return await store.put(reader);
    }

    /** List the packages the bundle's chunks import, sorted. */
    packages(): string[] {
        // take each import of another build, leaving the chunks and the package modules releases provide
        const paths = new Set(this.chunks.map((chunk) => chunk.path));
        const specifiers = this.chunks
            .flatMap((chunk) => [...chunk.imports, ...chunk.dynamicImports])
            .filter((each) => !paths.has(each) && !PackageModule.isSpecifier(each));

        return [...new Set(specifiers.map((specifier) => DependencyName.of(specifier)))].toSorted();
    }

    /** List the external specifiers a chunk reaches through its imports. */
    externals(path: string): string[] {
        // follow each chunk's imports once
        const chunks = new Map(this.chunks.map((chunk) => [chunk.path, chunk]));
        const reached = new Set<string>();
        const external = new Set<string>();
        const pending = [path];
        for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
            const chunk = chunks.get(next);
            for (const imported of [...(chunk?.imports ?? []), ...(chunk?.dynamicImports ?? [])]) {
                // list an import of another build, leaving the package modules releases provide
                if (!chunks.has(imported)) {
                    if (!PackageModule.isSpecifier(imported)) {
                        external.add(imported);
                    }
                } else if (!reached.has(imported)) {
                    reached.add(imported);
                    pending.push(imported);
                }
            }
        }

        return [...external].toSorted();
    }

    /** Resolve and load an image's modules for rolldown. */
    static #plugin(resolution: ModuleResolution, options: BuildLinkOptions): Plugin {
        const emitted = new Map<string, string>();

        return {
            name: "@destack/build/image",
            async resolveId(specifier, importer) {
                // keep an entry as it is
                if (importer === undefined) {
                    return { id: specifier };
                }

                // keep the root package's module external, bundling the others through the image
                if (specifier === options.package) {
                    return { id: specifier, external: true, moduleSideEffects: false };
                }

                // resolve through the image, refusing an unknown module
                const resolved = resolution.resolve(specifier, BuildLink.#url(importer));
                const isProvided =
                    specifier.startsWith(DESTACK_MODULE_SCHEME) || isHostModule(specifier);
                if (resolved === undefined && !isProvided) {
                    throw BuildError.of(
                        "DEPENDENCY_INVALID",
                        `import '${specifier}' of '${importer}' is invalid: missing from the image`,
                    );
                }

                // leave runtime and host modules external, and mark pure modules, package modules among them
                return resolved === undefined
                    ? { id: specifier, external: true, moduleSideEffects: true }
                    : {
                          id: BuildLink.#id(resolved),
                          moduleSideEffects:
                              !PackageModule.isSpecifier(specifier) &&
                              (await options.hasSideEffects(resolved)),
                      };
            },
            async load(loaded) {
                // load a module's code and map as an ES module
                const id = BuildLink.#url(loaded);
                const code = present(await options.load(id), `module '${id}' of the image`);
                const map = await options.map(id);

                return { code, moduleType: "js", ...(map === undefined ? {} : { map }) };
            },
            async transform(code, loaded) {
                // emit each file a module refers to by URL
                const id = BuildLink.#url(loaded);
                const emit = async (url: string) => {
                    // tell modules from assets
                    const located = resolution.locate(url);
                    const directory = `${options.directory}/${ASSET_DIRECTORY}/`;
                    const isAsset = located?.path.startsWith(directory) === true;
                    const isModule =
                        located !== undefined &&
                        !isAsset &&
                        (await options.load(url)) !== undefined;
                    const source = isModule ? undefined : await options.asset(url);

                    // emit a module or hashed asset at its path, and any other file by name
                    const chunk = () =>
                        this.emitFile({
                            type: "chunk",
                            id: BuildLink.#id(url),
                            fileName: present(located, `module '${url}'`).path,
                        });
                    const file = (bytes: Uint8Array<ArrayBuffer>) =>
                        this.emitFile(
                            isAsset
                                ? { type: "asset", fileName: located.path, source: bytes }
                                : { type: "asset", name: posix.basename(url), source: bytes },
                        );
                    const reference =
                        emitted.get(url) ??
                        (isModule ? chunk() : source === undefined ? undefined : file(source));

                    // emit it once
                    if (reference !== undefined) {
                        emitted.set(url, reference);
                    }

                    return reference;
                };

                return await BuildLink.#relocated(code, id, emit);
            },
        };
    }

    /** Map a module URL to a bundler id that parses as an ES module. */
    static #id(url: string): string {
        return url.endsWith(".cjs") ? `${url}${MODULE_SUFFIX}` : url;
    }

    /** Read the module URL of a bundler id. */
    static #url(id: string): string {
        return id.endsWith(`.cjs${MODULE_SUFFIX}`) ? id.slice(0, -MODULE_SUFFIX.length) : id;
    }

    /** Rewrite each literal file URL in a module to the file the bundle emits. */
    static async #relocated(
        code: string,
        url: string,
        emit: (url: string) => Promise<string | undefined>,
    ): Promise<{ readonly code: string; readonly map: SourceMap } | null> {
        // leave a module without `import.meta`, which holds no file URL
        if (!code.includes("import.meta")) {
            return null;
        }

        // find each `new URL("…", import.meta.url)`
        const parsed = parseSync(url, code, { lang: "js", sourceType: "module" });
        const named: { readonly start: number; readonly end: number; readonly target: string }[] =
            [];
        const pending: ESTree.Node[] = [parsed.program];
        for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
            // read the literal of a `new URL(…, import.meta.url)`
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

            // collect its file, else look inside it
            if (isNamed && typeof literal === "string") {
                const target = new URL(literal, `file://${url}`).pathname;
                named.push({ start: node.start, end: node.end, target });
            } else {
                pending.push(...children(node));
            }
        }

        // leave a module without file URLs as it is
        if (named.length === 0) {
            return null;
        }

        // emit each file and rewrite its URL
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
}
