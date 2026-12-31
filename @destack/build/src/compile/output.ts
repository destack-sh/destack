import { PackageModule } from "@destack/package";
import { TelemetryScope } from "@destack/telemetry";
import { isAbsolute, posix, relative, resolve } from "node:path";
import type { InlineConfig, Plugin, PluginOption } from "vite";
import { rolldown } from "rolldown";
import { dynamicImportVarsPlugin, importGlobPlugin } from "rolldown/experimental";
import type {
    LogLevel,
    InputOptions,
    LogOrStringHandler,
    ObjectHook,
    OutputAsset,
    OutputOptions,
    OutputChunk,
    RolldownOptions,
    RolldownLog,
} from "rolldown";
import {
    DependencyName,
    type DependencyRelease,
    PackageVersion,
    type DeclarationDescription,
} from "@destack/package";
import {
    type BuildExtension,
    type TransformCache,
    type Compilation,
    type Bundle,
    type DeclarationModule,
    type BundleMode,
    type DefinitionModule,
    DESTACK_MODULE_SCHEME,
    type OutputDescription,
    runtimeConditions,
    runtimeCss,
    runtimeTarget,
} from "@destack/package/build";
import { HostModuleResolver, isHostModule, isRuntimeModule } from "@destack/package/bun";
import type { BuildDescription } from "@destack/package/manifest";
import {
    PackageDefinition,
    PackageJson,
    type PackageId,
    PackageRole,
    type Sandbox,
    SideEffects,
} from "@destack/package";
import { PackagePath } from "@destack/package/file";
import { type PackageOutput, type PackageChunk, PUBLIC_DIRECTORY } from "@destack/package/manifest";
import { baselinePlugin, contextPlugin, modulePlugin } from "@destack/package/vite";
import type { ModuleTransformer } from "@destack/package/transform";
import { type Runtime } from "@destack/package/runtime";
import { Checkout, Project } from "../source/index.ts";
import { relativePath } from "../source/dependency.ts";
import type { DeclarationExport } from "../declaration/index.ts";
import type { BuildDirectory } from "../build/directory.ts";
import { type ModuleOptions } from "../build/build.ts";
import { BuildError, extensionFailureOf, bundleFailureOf } from "../error/index.ts";
import { sourcePlugin, mapSource } from "./source.ts";
import { dependencyPlugin, modulePath, type ModuleSource } from "./dependency.ts";
import {
    ASSET,
    assetPlugin,
    directoryPlugin,
    moduleScriptPlugin,
    readPublic,
    rawPlugin,
} from "./asset.ts";
import { transformPlugins } from "./extension.ts";
import { BuildWatch, type BuildWatchOutput } from "./watch.ts";
import { BundleRecorder, type ChunkFiles } from "./recorder.ts";

/** The directory of the chunks entries share, below an output's directory. */
const CHUNK_DIRECTORY = "chunk";

/** The directory of an output's assets and workers, below its directory. */
const ASSET_DIRECTORY = "asset";

/** A stylesheet import, by its extension, with or without a query. */
const STYLESHEET = /\.css(?:\?.*)?$/u;

/** An import with a query, which a build plugin transforms and no runtime loads from a release. */
const QUERY = /\?/u;

/** The Rolldown warning that plugins took a large share of a build, a timing report. */
const PLUGIN_TIMINGS = "PLUGIN_TIMINGS";

/** The empty module standing in for a stylesheet a server output imports. */
const EMPTY_STYLESHEET = "\0destack-empty-stylesheet";

/** A module path, by its extension. */
const MODULE = /\.[cm]?[jt]sx?$/u;

/** The encoder of generated text files. */
const ENCODER = new TextEncoder();

/** The runtime the compiler's transforms import for lowered code, bundled into each build. */
const TRANSFORM_HELPERS = "@oxc-project/runtime";

/** One output's build: its files, its description and the npm packages it imports. */
export interface OutputBuild {
    /** Dependencies, module imports, and generated file membership. */
    inspection: BuildDescription;
    /** The target output description. */
    output: PackageOutput;
    /** The emitted file of each package export, recorded with its imports at the end. */
    exported: Record<string, string>;
    /** The emitted file of each installed command, recorded with its imports at the end. */
    bins: Record<string, string>;
    /** Generated files and captured source assets. */
    files: Map<string, Uint8Array<ArrayBuffer>>;
    /** Source maps by generated file path, without embedded sourcesContent. */
    maps: Map<string, string>;
    /** The Destack packages its modules import, external to the output. */
    destack: Set<string>;
    /** The npm packages its modules import, external to the output. */
    npm: Set<string>;
    /** The chunks holding a module that runs code on import, by path below the output. */
    effectful: Set<string>;
    /** The module starting each entry's chunk, by entrypoint. */
    facades: Map<string, string>;
}

/** An output's warm bundle with what its plugins record across its rebuilds. */
interface BuildOutputWatch {
    /** The warm bundle. */
    readonly watch: BuildWatch;
    /** The build the plugins record loaded files, captured assets and the inspection into. */
    readonly recorded: OutputBuild;
    /** The bytes of each module the bundle loaded, by package path. */
    readonly sources: Map<string, Uint8Array<ArrayBuffer>>;
    /** The source file of each asset the bundle copies, by package path. */
    readonly assets: Map<string, string>;
    /** The directory the bundle names as its output, which it never writes. */
    readonly directory: string;
}

/** The resolved dependencies, sources, destination and entries one compilation reads. */
interface CompileInput {
    /** The resolved dependencies, by name. */
    readonly dependencies: Readonly<Record<string, DependencyRelease>>;
    /** The source bytes the build snapshots once each, by package path. */
    readonly sources: Pick<BuildDirectory, "retained" | "retain" | "copy">;
    /** The directory the build writes under. */
    readonly destinationRoot: string;
    /** The absolute source modules the output compiles. */
    readonly entries: readonly string[];
    /** The recorder of what the bundle's builds reference. */
    readonly recorder: BundleRecorder;
}

/** One module output a build compiles with the extensions of the package's dependency closure. */
export class ModuleOutput implements Compilation {
    /** The output's name. */
    readonly name: string;
    /** The output's settings. */
    readonly options: ModuleOptions;
    /** How the output bundles. */
    readonly mode: BundleMode;
    /** Whether the output emits hidden source maps to attach to the build. */
    readonly isMapped: boolean;
    /** Whether the output keeps a file-watching warm bundle across rebuilds. */
    readonly isWarm: boolean;
    /** The opened package source. */
    readonly project: Project;
    /** The package's declarations. */
    readonly declarations: readonly DeclarationDescription[];
    /** The module and export of each declaration, by its description. */
    readonly #exported: ReadonlyMap<DeclarationDescription, DeclarationModule>;
    /** Read the package's examples and scenarios, each by its name with the module exporting it. */
    readonly definitions: () => Promise<readonly DefinitionModule[]>;
    /** The extensions of the package and its dependencies. */
    readonly extensions: readonly BuildExtension[];
    /** The runtimes of each entrypoint that extensions add to the packages using the extensions. */
    readonly #entrypoints: Readonly<Record<string, readonly Runtime[]>>;
    /** The build's cache of files the extensions' transforms derive. */
    readonly cache: TransformCache;
    /** The modules extensions emit, by package entrypoint. */
    readonly #entries = new Map<string, string>();
    /** The build's module transformer, stamping each module once across its passes. */
    readonly #transformer: ModuleTransformer;
    /** The host modules the runtime supplies, and those importers replace with nothing. */
    readonly #hosts: HostModuleResolver;
    /** The output's warm bundle in development, once its first build starts it. */
    #watch: BuildOutputWatch | undefined;
    /** The spans and records of the output's bundles. */
    readonly #scope: TelemetryScope;

    /** Create the compilation of one output from its settings, package and inspection. */
    constructor(
        name: string,
        options: ModuleOptions,
        mode: BundleMode,
        project: Project,
        declarations: readonly DeclarationExport[],
        definitions: () => Promise<readonly DefinitionModule[]>,
        extensions: readonly BuildExtension[],
        cache: TransformCache,
        transformer: ModuleTransformer,
        isWarm = false,
        isMapped = false,
    ) {
        // store the output's settings, package and inspection
        this.name = name;
        this.options = options;
        this.mode = mode;
        this.isMapped = isMapped;
        this.isWarm = isWarm;
        this.project = project;
        this.declarations = declarations.map((declaration) => declaration.description);
        this.#exported = new Map(
            declarations.map((declaration) => [
                declaration.description,
                { file: declaration.file, export: declaration.export },
            ]),
        );
        this.definitions = definitions;
        this.extensions = extensions;
        this.#entrypoints = Object.fromEntries(
            extensions.flatMap((extension) => Object.entries(extension.entrypoints ?? {})),
        );
        this.cache = cache;
        this.#transformer = transformer;
        this.#hosts = new HostModuleResolver(project.runtime, project.environment.files);
        this.#scope = TelemetryScope.of(import.meta.destack.package, project.environment.telemetry);
    }

    /** The package the build compiles. */
    get package(): PackageVersion {
        return this.project.packageJson.package;
    }

    /** The package's source directory. */
    get directory(): string {
        return this.project.directory;
    }

    /** The absolute source modules the output compiles, by export path. */
    get exports(): Readonly<Record<string, string>> {
        return this.project.exports;
    }

    /** The names of the packages the package requires at run time, and of its fixture apps. */
    get requires(): ReadonlySet<string> {
        return new Set([
            ...PackageJson.runtimeDependencies(this.project.packageJson),
            ...this.fixtures,
        ]);
    }

    /** The names of the Destack packages the package's modules resolve, by id. */
    get packages(): ReadonlyMap<PackageId, string> {
        return new Map([...this.project.tree.ids].map(([name, id]) => [id, name]));
    }

    /** The names of the package's fixture apps: its devDependencies a space installs. */
    get fixtures(): ReadonlySet<string> {
        const { packageJson, tree } = this.project;
        const developed = Object.keys(packageJson.devDependencies ?? {});

        return new Set(
            developed.filter((name) => {
                const role = tree.packages[name]?.build?.role;

                return role !== undefined && PackageRole.isInstallable(role);
            }),
        );
    }

    /** The runtime the output runs on. */
    get runtime(): Runtime {
        return this.project.runtime;
    }

    /** What the package's workloads and views always use beyond the bare sandbox. */
    get sandbox(): Sandbox {
        return this.project.packageJson.definition.sandbox ?? {};
    }

    /** Locate the module and export of one of the package's declarations. */
    locate(declaration: DeclarationDescription): DeclarationModule {
        const exported = this.#exported.get(declaration);
        if (exported === undefined) {
            throw BuildError.of(
                "DECLARATION_INVALID",
                `declaration ${declaration.kind} '${declaration.name}' is invalid: missing export`,
            );
        }

        return exported;
    }

    /** The module each entrypoint emits. */
    get entries(): ReadonlyMap<string, string> {
        return this.#entries;
    }

    /** Emit a module as a chunk the package exports under an entrypoint. */
    entry(entrypoint: string, module: string): void {
        // refuse an entrypoint taken twice
        if (this.#entries.has(entrypoint) || Object.hasOwn(this.project.exports, entrypoint)) {
            throw BuildError.of(
                "ENTRY_INVALID",
                `entrypoint '${entrypoint}' is invalid: a duplicate`,
            );
        }
        this.#entries.set(entrypoint, module);
    }

    /** Compile the output into a build directory, then let the extensions describe it. */
    async compile(
        dependencies: Readonly<Record<string, DependencyRelease>>,
        files: BuildDirectory,
    ): Promise<OutputBuild> {
        // emit extension entries before checking whether the output has modules to bundle
        const compiled = this.#createBuild();
        const plugins = this.plugins();
        const entries = await this.#readEntries(compiled);
        if (entries === undefined) {
            this.#recordExports(compiled, [], new Map());

            return compiled;
        }

        // bundle once by default, and on the warm bundle when kept warm
        const bundled = this.isWarm
            ? await this.#compileWarm(dependencies, files, compiled, entries)
            : await this.#compileOnce(dependencies, files, compiled, entries, plugins);

        // copy a browser output's public files unchanged below its public directory, as Vite's `publicDir`
        if (this.runtime === "browser") {
            const { directory } = bundled.output;
            for (const [path, bytes] of await readPublic(
                this.project.directory,
                this.project.environment.files,
            )) {
                bundled.files.set(
                    PackagePath.parse(`${directory}/${PUBLIC_DIRECTORY}/${path}`),
                    bytes,
                );
            }
        }

        return bundled;
    }

    /** Bundle a browser output with Vite and a server output with Rolldown, once. */
    async #compileOnce(
        dependencies: Readonly<Record<string, DependencyRelease>>,
        files: BuildDirectory,
        compiled: OutputBuild,
        entries: readonly string[],
        plugins: PluginOption[],
    ): Promise<OutputBuild> {
        // bundle the entries with the extensions' plugins
        const recorder = new BundleRecorder(this.directory, this.project.environment.files);
        const destinationRoot = files.directory;
        const input = { dependencies, sources: files, destinationRoot, entries, recorder };
        const generated =
            this.runtime === "browser"
                ? await runVite(this.#configuration(compiled, plugins, input), this.directory)
                : await runRolldown(
                      await this.#serverOptions(compiled, plugins, input),
                      this.directory,
                  );

        return this.#finish(generated, compiled, importedFiles(generated));
    }

    /** Take the newest output of the warm bundle, started once, into a build directory. */
    async #compileWarm(
        dependencies: Readonly<Record<string, DependencyRelease>>,
        files: BuildDirectory,
        compiled: OutputBuild,
        entries: readonly string[],
    ): Promise<OutputBuild> {
        // take the newest output of the warm bundle
        const [watch, { generated, modules, chunks }] = await this.#latest(dependencies, entries);

        // keep the files of the modules still in the graph, the sources retained and the assets copied
        const { recorded, sources } = watch;
        const live = new Set(modules.map((id) => relativePath(this.directory, modulePath(id))));
        const isLive = (path: string) => !MODULE.test(path) || live.has(path);
        for (const [path, bytes] of recorded.files) {
            if (isLive(path)) {
                compiled.files.set(path, bytes);
            }
        }
        for (const [path, bytes] of sources) {
            if (isLive(path)) {
                files.retain(path, bytes);
            }
        }
        for (const [path, source] of watch.assets) {
            if (live.has(path)) {
                await files.copy(path, source);
            }
        }
        compiled.inspection = { ...recorded.inspection };
        compiled.destack = new Set(recorded.destack);
        compiled.npm = new Set(recorded.npm);
        compiled.facades = new Map(recorded.facades);

        return this.#finish(generated, compiled, chunks);
    }

    /** Take the warm bundle's newest output, starting a bundle when none runs or one restyled. */
    async #latest(
        dependencies: Readonly<Record<string, DependencyRelease>>,
        entries: readonly string[],
    ): Promise<[BuildOutputWatch, BuildWatchOutput]> {
        // take the running bundle's output, started once
        const start = () =>
            this.#scope.span("destack.bundle.start", {}, () => this.#start(dependencies, entries));
        const isStarted = this.#watch === undefined;
        this.#watch ??= await start();
        const running = this.#watch;
        const [watch, taken] = await this.#output(running).then(
            (output): [BuildOutputWatch, BuildWatchOutput] => [running, output],
            async (error: unknown): Promise<[BuildOutputWatch, BuildWatchOutput]> => {
                // start a new bundle when a running one broke, taking its full first build
                if (isStarted || !BuildError.is(error, "BUNDLE_BROKEN")) {
                    throw error;
                }
                const started = await start();
                this.#watch = started;

                return [started, await this.#output(started)];
            },
        );

        // start a new browser bundle when a rebuild left the running one stale, taking its full first build
        const isBrowser = this.runtime === "browser";
        if (watch === running && !isStarted && isBrowser && (await running.watch.isStale())) {
            await this[Symbol.asyncDispose]();
            this.#watch = await start();
            const started = this.#watch;

            return [started, await this.#output(started)];
        }

        return [watch, taken];
    }

    /** Take a bundle's newest output, stopping a broken bundle. */
    async #output(running: BuildOutputWatch): Promise<BuildWatchOutput> {
        try {
            return await this.#scope.span("destack.bundle.latest", {}, async (span) => {
                // take the output, recording how many builds it took
                const before = running.watch.builds;
                const taken = await running.watch.latest();
                span.setAttribute("destack.bundle.builds", running.watch.builds - before);

                return taken;
            });
        } catch (error) {
            // stop a broken bundle, so the next compile starts it again
            if (BuildError.is(error, "BUNDLE_BROKEN")) {
                await this[Symbol.asyncDispose]();
            }
            throw error;
        }
    }

    /** Stop the output's warm bundle and remove its output directory. */
    async [Symbol.asyncDispose](): Promise<void> {
        const running = this.#watch;
        this.#watch = undefined;
        if (running !== undefined) {
            await running.watch[Symbol.asyncDispose]();
            await this.project.environment.files.remove(running.directory, { recursive: true });
        }
    }

    /** Start the output's warm bundle on the options a release build uses. */
    async #start(
        dependencies: Readonly<Record<string, DependencyRelease>>,
        entries: readonly string[],
    ): Promise<BuildOutputWatch> {
        // record the loaded modules across rebuilds, reading each module anew in each rebuild
        const { files } = this.project.environment;
        const directory = await files.makeTemporaryDirectory("destack-develop-");
        const recorded = this.#createBuild();
        const sources = new Map<string, Uint8Array<ArrayBuffer>>();
        const retained = new Map<string, Uint8Array<ArrayBuffer>>();
        const assets = new Map<string, string>();
        const retaining = {
            retained,
            retain: (path: string, bytes: Uint8Array<ArrayBuffer>) => {
                retained.set(path, bytes);
                sources.set(path, bytes);
            },
            copy: async (path: string, source: string) => {
                assets.set(path, source);
            },
        };
        const rebuilding: Plugin = {
            name: "@destack/build/rebuild",
            buildStart: () => retained.clear(),
        };

        // collect the plugins, which emit this bundle's entries anew
        const plugins = [rebuilding, ...this.plugins()];
        const recorder = new BundleRecorder(this.directory, files);
        const input = {
            dependencies,
            sources: retaining,
            destinationRoot: directory,
            entries,
            recorder,
        };

        // start a server output's bundle on its options, its first output from the bundle
        if (this.runtime !== "browser") {
            const options = await this.#serverOptions(recorded, plugins, input);
            const { output, ...rest } = options;
            const watch = await BuildWatch.start(
                rest,
                output,
                this.directory,
                this.project.environment,
                recorder,
                undefined,
            );

            return { watch, recorded, sources, assets, directory };
        }

        // build a browser output with Vite once, capturing its final options for the bundle
        const captured: {
            input?: InputOptions;
            output?: OutputOptions;
            modules?: readonly string[];
        } = {};
        const capturing: Plugin = {
            name: "@destack/build/capture",
            enforce: "post",
            options(options) {
                captured.input = options;
            },
            outputOptions(options) {
                captured.output = options;
            },
            generateBundle() {
                captured.modules = [...this.getModuleIds()];
            },
        };
        const recording = [...plugins, capturing, recorder.vitePlugin()];
        const configuration = this.#configuration(recorded, recording, input);
        const generated = await runVite(configuration, this.directory);
        const { input: options, output, modules } = captured;
        if (options === undefined || output === undefined || modules === undefined) {
            throw BuildError.of("INVARIANT_BROKEN", "vite built without its bundler options");
        }
        recorder.clear();
        const first = { generated, modules, chunks: importedFiles(generated) };
        const watch = await BuildWatch.start(
            options,
            output,
            this.directory,
            this.project.environment,
            recorder,
            first,
        );

        return { watch, recorded, sources, assets, directory };
    }

    /** Read the output's stylesheets and pages, returning its module entries if it has any. */
    async #readEntries(compiled: OutputBuild): Promise<string[] | undefined> {
        // export each stylesheet as the source file the build ships, compiling the modules alone
        const { project } = this;
        const exported = Object.entries(project.exports);
        for (const [name, entry] of exported.filter(([, path]) => path.endsWith(".css"))) {
            compiled.exported[name] = PackagePath.parse(relativePath(project.directory, entry));
            compiled.files.set(
                compiled.exported[name],
                await project.environment.files.readFile(entry),
            );
        }
        const entries = [
            ...exported.map(([, entry]) => entry).filter((entry) => !entry.endsWith(".css")),
            ...Object.values(project.bins),
        ];
        if (!entries.length && !this.#entries.size) {
            return undefined;
        }
        if (entries.some((entry) => entry.endsWith(".html")) && project.runtime !== "browser") {
            throw BuildError.of(
                "ENTRY_INVALID",
                "HTML entry is invalid: entries in HTML require the browser runtime",
            );
        }

        // retain HTML before Vite rewrites its module and asset references
        await retainPages(project, entries, compiled.files);

        return entries;
    }

    /** Map the generated files to the exports, then let the extensions describe the output. */
    #finish(
        generated: readonly (OutputChunk | OutputAsset)[],
        compiled: OutputBuild,
        chunks: ReadonlyMap<string, ChunkFiles>,
    ): OutputBuild {
        // refuse package modules excluded from the build cache key
        for (const item of generated) {
            if (item.type !== "chunk") {
                continue;
            }
            for (const id of item.moduleIds) {
                if (id.startsWith("\0")) {
                    continue;
                }
                const path = relativePath(this.directory, modulePath(id));
                if (Checkout.isUnread(path)) {
                    throw BuildError.of(
                        "BUNDLE_INVALID",
                        `module '${path}' is invalid: builds cannot import unread test files`,
                    );
                }
            }
        }

        // map authored and emitted entries to generated files
        this.#collect(generated, compiled);
        this.#exportEntries(generated, compiled.exported, compiled.facades);

        // let each extension describe the compiled output's workloads and views, then record the exports' imports
        this.#describeOutput(generated, compiled, chunks);
        this.#recordExports(compiled, generated, chunks);

        return compiled;
    }

    /** Create the empty files and descriptions of the output under its output directory. */
    #createBuild(): OutputBuild {
        const output: PackageOutput = {
            runtime: this.project.runtime,
            emit: true,
            workloads: {},
            views: {},
            directory: `output/${this.name}`,
            exports: {},
            peers: {},
        };

        return {
            inspection: { packages: {}, inputs: {}, outputs: {} },
            output,
            exported: {},
            bins: {},
            files: new Map(),
            maps: new Map(),
            destack: new Set(),
            npm: new Set(),
            effectful: new Set(),
            facades: new Map(),
        };
    }

    /** Let each extension describe the compiled output's workloads and views. */
    #describeOutput(
        generated: readonly (OutputChunk | OutputAsset)[],
        compiled: OutputBuild,
        chunks: ReadonlyMap<string, ChunkFiles>,
    ): void {
        // expose the exports, and the declarations and stylesheets of each entrypoint
        const bundle: Bundle = {
            exports: compiled.exported,
            declarations: (entrypoint) => this.#declarationsOf(entrypoint, compiled),
            stylesheets: (entrypoint) => [
                ...this.#filesOf(
                    entrypoint,
                    compiled.exported[entrypoint],
                    generated,
                    compiled,
                    chunks,
                ).stylesheets,
            ],
        };

        // merge each extension's description into the output
        for (const extension of this.extensions) {
            merge(compiled.output, describe(extension, this, bundle));
        }
    }

    /** Record each export's emitted file with the specifiers and files its chunks import. */
    #recordExports(
        compiled: OutputBuild,
        generated: readonly (OutputChunk | OutputAsset)[],
        chunks: ReadonlyMap<string, ChunkFiles>,
    ): void {
        // walk a module entry's chunks, and record no imports of a stylesheet or a page
        for (const [name, path] of Object.entries(compiled.exported)) {
            const isModule = compiled.facades.has(name);
            const files = isModule
                ? this.#filesOf(name, path, generated, compiled, chunks)
                : { stylesheets: [], assets: [] };
            compiled.output.exports[name] = {
                path,
                imports: isModule ? this.#importsOf(name, path, compiled) : [],
                stylesheets: [...files.stylesheets],
                assets: [...files.assets],
            };
        }

        // record each command's emitted module with its imports, requiring it generated
        const bins: Record<string, PackageChunk> = {};
        for (const command of Object.keys(this.project.bins)) {
            const path = compiled.bins[command];
            if (path === undefined) {
                throw BuildError.of("INVARIANT_BROKEN", `missing generated command: '${command}'`);
            }
            const files = this.#filesOf(command, path, generated, compiled, chunks);
            bins[command] = {
                path,
                imports: this.#importsOf(command, path, compiled),
                stylesheets: [...files.stylesheets],
                assets: [...files.assets],
            };
        }
        if (Object.keys(bins).length > 0) {
            compiled.output.bins = bins;
        }
    }

    /** Collect the extensions' transforms and plugins anew, the extensions emitting the entries. */
    plugins(): PluginOption[] {
        // forget the entries the extensions emitted before, as they emit them again
        this.#entries.clear();

        // collect each extension's plugins, reporting its failure as the build's
        const compiling = this.extensions.flatMap((extension) => {
            try {
                return extension.compile?.(this) ?? [];
            } catch (cause) {
                throw extensionFailureOf(cause, this.directory);
            }
        });

        // transform with the context the output builds in
        const context = {
            directory: this.directory,
            runtime: this.runtime,
            // render components on the server runtimes, which run them without a document
            server: this.runtime !== "browser",
            mode: this.mode,
            dependencies: this.project.tree.builds,
            resolver: this.project.resolver,
            cache: this.cache,
            environment: this.project.environment,
        };

        return [...transformPlugins(this.extensions, context), ...compiling];
    }

    /** Configure Vite to compile the output's entries into the build directory. */
    #configuration(
        compiled: OutputBuild,
        plugins: readonly PluginOption[],
        input: CompileInput,
    ): InlineConfig {
        // read the output's settings and the runtime's resolution
        const { options, project } = this;
        const destination = resolve(input.destinationRoot, compiled.output.directory);
        const locations = new Map<string, ModuleSource>();
        const conditions = runtimeConditions(project.runtime);

        return {
            root: project.directory,
            configFile: false,
            tsconfig: project.configuration,
            envDir: false,
            publicDir: false,
            base: options.base ?? "./",
            logLevel: "silent",
            define: { "process.env.NODE_ENV": JSON.stringify("production") },
            resolve: { conditions },
            // lower stylesheets to the baseline browsers too
            css: runtimeCss(project.runtime),
            ssr: {
                noExternal: true,
                // compile both server runtimes as module trees, their dependencies external
                target: "node",
                resolve: { conditions },
            },
            plugins: [
                // refuse module scripts referenced as assets, and run the browser baseline first in each entry
                ...(project.runtime === "browser"
                    ? [moduleScriptPlugin(), baselinePlugin(), contextPlugin()]
                    : []),
                ...this.#packagePlugins(compiled, input, locations),
                ...plugins,
                modulePlugin(this.#transformer, "release"),
            ],
            // give worker bundles their modules' metadata and the browser baseline, recording what they load
            worker: {
                plugins: () => [
                    input.recorder.worker(),
                    modulePlugin(this.#transformer, "release"),
                    baselinePlugin(),
                    contextPlugin(),
                ],
            },
            build: {
                emitAssets: true,
                modulePreload: false,
                // emit the files Vite names itself, such as a worker's, in the output's asset directory
                assetsDir: ASSET_DIRECTORY,
                write: false,
                outDir: destination,
                emptyOutDir: false,
                ssr: project.runtime !== "browser",
                // emit current syntax for the server runtimes Destack ships, and baseline syntax for browsers
                target: runtimeTarget(project.runtime),
                // minify the browser's modules in a release unless asked otherwise, leaving the server runtimes' as transpiled
                minify:
                    project.runtime === "browser" && (options.minify ?? this.mode === "release"),
                sourcemap: this.isMapped ? "hidden" : false,
                copyPublicDir: false,
                rolldownOptions: this.#rolldownOptions(compiled, input, destination, locations),
            },
        };
    }

    /** Configure Rolldown to compile a server output's modules into the build. */
    async #serverOptions(
        compiled: OutputBuild,
        plugins: readonly PluginOption[],
        input: CompileInput,
    ): Promise<RolldownOptions & { readonly output: OutputOptions }> {
        // order the plugins as Vite does, the pre ones first, and call each as in a server build
        const { project } = this;
        const destination = resolve(input.destinationRoot, compiled.output.directory);
        const locations = new Map<string, ModuleSource>();
        const flattened = [
            serverStylePlugin(),
            rawPlugin(project.environment.files),
            assetPlugin(project.environment.files, input.recorder),
            ...this.#packagePlugins(compiled, input, locations),
            ...(await flattenPlugins(plugins)),
            modulePlugin(this.#transformer, "release"),
        ];
        const ordered = [
            ...flattened.filter((plugin) => plugin.enforce === "pre"),
            ...flattened.filter((plugin) => plugin.enforce === undefined),
            ...flattened.filter((plugin) => plugin.enforce === "post"),
        ];

        // write the modules with the runtime's syntax and the production environment
        const options = this.#rolldownOptions(compiled, input, destination, locations);

        return {
            ...options,
            // expand template imports into literal ones over the files they match, as Vite's builds do
            plugins: [
                ...ordered.map((plugin) => serverPlugin(plugin)),
                dynamicImportVarsPlugin({ sourcemap: this.isMapped }),
                importGlobPlugin(),
            ],
            transform: {
                target: runtimeTarget(project.runtime),
                define: { "process.env.NODE_ENV": JSON.stringify("production") },
            },
            output: {
                ...options.output,
                dir: destination,
                sourcemap: this.isMapped ? "hidden" : false,
            },
        };
    }

    /** Create the plugins for the package's directories, sources, dependencies and entries. */
    #packagePlugins(
        compiled: OutputBuild,
        input: CompileInput,
        locations: Map<string, ModuleSource>,
    ): Plugin[] {
        // share captured assets between the directory and dependency plugins
        const { project } = this;
        const assets = new Map<string, Uint8Array<ArrayBuffer>>();

        return [
            directoryPlugin(
                project.directory,
                compiled.files,
                assets,
                project.environment,
                project.resolver,
                input.recorder,
            ),
            input.recorder.plugin(),
            sourcePlugin(
                project.directory,
                project.packageJson.package.name,
                compiled.files,
                input.sources,
                project.environment,
            ),
            dependencyPlugin(
                project,
                input.dependencies,
                compiled.inspection,
                compiled.files,
                compiled.output.directory,
                project.runtime,
                undefined,
                locations,
                assets,
            ),
            this.#entryPlugin(compiled.facades),
            this.#hosts.plugin(),
        ];
    }

    /** Configure Rolldown's resolution, inputs, externals and generated file names. */
    #rolldownOptions(
        compiled: OutputBuild,
        input: CompileInput,
        destination: string,
        locations: ReadonlyMap<string, ModuleSource>,
    ): InputOptions & { readonly output: OutputOptions } {
        // resolve for the runtime's platform
        const { project } = this;
        const directory = compiled.output.directory;
        const isBun = project.runtime === "bun";
        const isBrowser = project.runtime === "browser";

        return {
            platform: isBun ? "node" : "browser",
            resolve: {
                mainFields: isBun ? ["module", "main"] : ["browser", "module", "main"],
                conditionNames: runtimeConditions(project.runtime),
            },
            cwd: project.directory,
            // compile with the engine's options, as a package's tsconfig serves its editor
            tsconfig: project.configuration,
            experimental: { attachDebugInfo: "none" },
            input: Object.fromEntries(
                input.entries.map((entry) => [entryName(project.directory, entry), entry]),
            ),
            preserveEntrySignatures: "strict",
            // record Rolldown's report of slow plugins on the compile's span
            onLog: (level, log, handler) => {
                failOnWarning(level, log, handler, this.#scope, input.entries);
            },
            external: (specifier, importer) =>
                this.#isExternal(specifier, importer, input.dependencies, compiled),
            output: {
                format: "esm",
                // preserve function and class names in minified server modules, as error families and telemetry read them
                keepNames: !isBrowser,
                // keep each browser module at its own path, so a link drops the modules nothing imports
                preserveModules: isBrowser,
                preserveModulesRoot: project.directory,
                // name each entry and module by its path, other packages left to the import map
                entryFileNames: "[name].js",
                chunkFileNames: `${CHUNK_DIRECTORY}/[name]-[hash].js`,
                // name each asset by its file's name alone, wherever its source lives
                assetFileNames: ({ names: [name = "asset"] }) =>
                    `${ASSET_DIRECTORY}/${posix.basename(name, posix.extname(name))}-[hash][extname]`,
                // omit embedded sourcesContent from emitted maps
                sourcemapExcludeSources: true,
                sourcemapPathTransform(source, map) {
                    const generatedMap = `${directory}/${relativePath(destination, map)}`;

                    return mapSource(source, map, generatedMap, locations);
                },
            },
        };
    }

    /** Retain generated paths and source maps, and map the package's exports to generated files. */
    #collect(generated: readonly (OutputChunk | OutputAsset)[], compiled: OutputBuild): void {
        // find the source maps to skip
        const { project } = this;
        const directory = compiled.output.directory;
        const unmapped = this.#unmapped(generated);
        for (const entry of generated) {
            // keep source map assets out of the runtime build files
            if (entry.type === "asset" && entry.fileName.endsWith(".map")) {
                continue;
            }

            // write the runtime file without any source map comment
            const path = PackagePath.parse(`${directory}/${entry.fileName}`);
            const content = entry.type === "asset" ? entry.source : entry.code;
            compiled.files.set(
                path,
                typeof content === "string" ? ENCODER.encode(content) : Uint8Array.from(content),
            );

            // export a module entry's chunk and an HTML entry's page
            for (const [name, source] of Object.entries(project.exports)) {
                if (entry.type === "chunk" && entry.facadeModuleId === source) {
                    compiled.exported[name] = path;
                    compiled.facades.set(name, source);
                }
                if (
                    entry.type === "asset" &&
                    source.endsWith(".html") &&
                    entry.fileName === relativePath(project.directory, source)
                ) {
                    compiled.exported[name] = path;
                }
            }

            // take a command's chunk
            for (const [command, source] of Object.entries(project.bins)) {
                if (entry.type === "chunk" && entry.facadeModuleId === source) {
                    compiled.bins[command] = path;
                }
            }

            // mark the chunks holding a module with side effects, as package.json declares them
            const { sideEffects } = project.packageJson;
            if (
                entry.type === "chunk" &&
                typeof sideEffects !== "boolean" &&
                entry.moduleIds.some(
                    (id) =>
                        id.startsWith(`${project.directory}/`) &&
                        SideEffects.has(
                            sideEffects,
                            relativePath(project.directory, modulePath(id)),
                        ),
                )
            ) {
                compiled.effectful.add(entry.fileName);
            }

            // collect a chunk's hidden source map separately for attachment
            if (
                entry.type === "chunk" &&
                entry.map !== null &&
                (entry.sourcemapFileName === null || !unmapped.has(entry.sourcemapFileName))
            ) {
                compiled.maps.set(path, entry.map.toString());
            }
        }
    }

    /** List the source maps of chunks built from generated sources only. */
    #unmapped(generated: readonly (OutputChunk | OutputAsset)[]): ReadonlySet<string> {
        // map every chunk of a package without generated sources
        const { project } = this;
        const globs = project.packageJson.definition.generated ?? [];
        if (globs.length === 0) {
            return new Set();
        }

        // take the maps of chunks of generated sources only
        const isGenerated = (id: string) =>
            id.startsWith(`${project.directory}/`) &&
            SideEffects.has(globs, relativePath(project.directory, modulePath(id)));
        const maps = generated.flatMap((entry) =>
            entry.type === "chunk" &&
            entry.sourcemapFileName !== null &&
            entry.moduleIds.length > 0 &&
            entry.moduleIds.every(isGenerated)
                ? [entry.sourcemapFileName]
                : [],
        );

        return new Set(maps);
    }

    /** Export each emitted entry's chunk under its entrypoint, requiring every export. */
    #exportEntries(
        generated: readonly (OutputChunk | OutputAsset)[],
        exports: Record<string, string>,
        facades: ReadonlyMap<string, string>,
    ): void {
        // export each entry's emitted chunk under its entrypoint
        for (const entrypoint of this.#entries.keys()) {
            const facade = facades.get(entrypoint);
            const chunk = generated.find(
                (entry) => entry.type === "chunk" && entry.facadeModuleId === facade,
            );
            if (chunk === undefined) {
                throw BuildError.of("INVARIANT_BROKEN", `missing generated entry: '${entrypoint}'`);
            }
            exports[entrypoint] = PackagePath.parse(`output/${this.name}/${chunk.fileName}`);
        }

        // require every package export to be generated
        for (const name of Object.keys(this.project.exports)) {
            if (exports[name] === undefined) {
                throw BuildError.of("INVARIANT_BROKEN", `missing generated entry: '${name}'`);
            }
        }
    }

    /** Emit a chunk per entry and remember the module each chunk starts from. */
    #entryPlugin(facades: Map<string, string>): Plugin {
        const entries = this.#entries;
        const references = new Map<string, string>();

        return {
            name: "@destack/build/entry",
            buildStart() {
                // emit each entry as a chunk with its entrypoint as name
                for (const [entrypoint, module] of entries) {
                    const name = entrypoint.replace(/^\.\//u, "").replaceAll("/", "-");
                    const reference = this.emitFile({
                        type: "chunk",
                        id: module,
                        fileName: `${name}.js`,
                        preserveSignature: "strict",
                    });
                    references.set(entrypoint, reference);
                }
            },
            generateBundle(_, bundle) {
                // remember the module starting each entry's chunk
                for (const [entrypoint, reference] of references) {
                    const chunk = bundle[this.getFileName(reference)];
                    if (chunk?.type === "chunk" && chunk.facadeModuleId !== null) {
                        facades.set(entrypoint, chunk.facadeModuleId);
                    }
                }
            },
        };
    }

    /** Mark host modules and registry releases external, refusing undeclared dependencies. */
    #isExternal(
        specifier: string,
        importer: string | undefined,
        dependencies: Readonly<Record<string, DependencyRelease>>,
        compiled: Pick<OutputBuild, "destack" | "npm">,
    ): boolean {
        // leave host modules to the host plugin, which keeps, empties or refuses them, and keep the Destack host's
        if (isHostModule(specifier)) {
            return false;
        } else if (specifier.startsWith(DESTACK_MODULE_SCHEME)) {
            return true;
        }

        // compile the package's own modules into the output
        if (this.#isOwn(specifier)) {
            return false;
        }

        // check the import of a dependency once, for its modules and files alike
        this.#requireImport(specifier, importer);

        // bundle a dependency's stylesheets, assets and queried files, which no runtime loads by import
        if (STYLESHEET.test(specifier) || ASSET.test(specifier) || QUERY.test(specifier)) {
            return false;
        }

        // keep its modules external, linked from its release
        return this.#isExternalRelease(specifier, importer, dependencies, compiled);
    }

    /** Check whether a specifier refers to a module of the package itself. */
    #isOwn(specifier: string): boolean {
        const name = DependencyName.of(specifier);

        return (
            specifier.startsWith(".") ||
            specifier.startsWith("/") ||
            specifier.startsWith("\0") ||
            specifier.startsWith("virtual:") ||
            specifier.startsWith("#") ||
            name === this.project.packageJson.package.name ||
            name === TRANSFORM_HELPERS
        );
    }

    /** Refuse an import of a dependency the package does not declare, or may not import. */
    #requireImport(specifier: string, importer: string | undefined): void {
        // require a declared dependency, an engine package that engine extensions import,
        //  or a fixture app that a generated entry imports
        const dependency = DependencyName.of(specifier);
        const { packageJson, engine, tree } = this.project;
        const by = importer ?? packageJson.package.name;
        const isGenerated = importer?.startsWith(`${this.project.directory}/`) !== true;
        const isEngined = packageJson.engines["destack"] !== undefined && engine.has(dependency);
        const isFixture = isGenerated && this.fixtures.has(dependency);
        const isDeclared = PackageJson.runtimeDependencies(packageJson).includes(dependency);
        if (!isEngined && !isFixture && !isDeclared) {
            throw BuildError.of(
                "DEPENDENCY_INVALID",
                `runtime dependency '${dependency}' of '${by}' is invalid: undeclared`,
            );
        }

        // check only the package's own imports further, the build's generated entries aside
        if (isGenerated) {
            return;
        }
        tree.refuseInternal(specifier);

        // refuse an import the layout forbids between two Destack packages, npm packages having no role
        const role = tree.packages[dependency]?.build?.role;
        if (role !== undefined) {
            const entry = specifier === dependency ? "." : `.${specifier.slice(dependency.length)}`;
            PackageDefinition.requireImport(
                {
                    name: packageJson.package.name,
                    role: packageJson.definition.role,
                    isTest: Project.isTest(relative(this.project.directory, modulePath(importer))),
                },
                { name: dependency, role },
                entry,
            );
        }
    }

    /** Mark a dependency's Destack release external, or leave an npm package to the tree. */
    #isExternalRelease(
        specifier: string,
        importer: string | undefined,
        dependencies: Readonly<Record<string, DependencyRelease>>,
        compiled: Pick<OutputBuild, "destack" | "npm">,
    ): boolean {
        // keep a Destack dependency external
        const dependency = DependencyName.of(specifier);
        const by = importer ?? this.project.packageJson.package.name;
        const selected = dependencies[dependency];
        if (selected?.kind === "destack") {
            const runtimes = this.project.tree.runtimes(specifier, this.#entrypoints);
            if (runtimes !== undefined && !runtimes.includes(this.runtime)) {
                throw BuildError.of(
                    "RUNTIME_MODULE_INVALID",
                    `dependency '${specifier}' of '${by}' is invalid: missing '${this.runtime}' module`,
                );
            }
            compiled.destack.add(dependency);
        }
        // leave an npm package to the dependency tree, which links it
        else if (selected === undefined) {
            compiled.npm.add(dependency);
        }
        // refuse an npm package's build selected as a dependency, which the tree links instead
        else {
            throw BuildError.of(
                "DEPENDENCY_INVALID",
                `runtime dependency '${dependency}' is invalid: an npm package, which the dependency tree links`,
            );
        }

        return true;
    }

    /** Select an entrypoint's module declarations, including ones shaken out of its chunks. */
    #declarationsOf(entrypoint: string, compiled: OutputBuild): DeclarationDescription[] {
        // require an emitted entrypoint, whose chunks' imports recording its export checked
        const { inspection } = compiled;
        const emitted = compiled.exported[entrypoint];
        const facade = compiled.facades.get(entrypoint);
        if (emitted === undefined || facade === undefined) {
            throw BuildError.of(
                "INVARIANT_BROKEN",
                `emitted entrypoint '${entrypoint}' is missing`,
            );
        }

        // start from the entry's module as the dependency plugin records it
        const root = isAbsolute(facade)
            ? relativePath(this.directory, facade)
            : facade.replaceAll(this.directory, ".");
        const sources = Object.entries(inspection.inputs)
            .filter(([, input]) => input.package === undefined && modulePath(input.path) === root)
            .map(([id]) => id);
        if (!sources.length) {
            throw BuildError.of("INVARIANT_BROKEN", `missing input of entrypoint: '${entrypoint}'`);
        }

        // select the declarations the files of the entry's modules declare
        const paths = this.#readFiles(sources, inspection);

        return this.declarations.filter((declaration) => {
            const owner = declaration.symbol.package;

            return (
                paths.get(`${owner.name}@${owner.version}`)?.has(declaration.source.file) === true
            );
        });
    }

    /** List the stylesheets and assets an entry's chunks import, statically or on demand. */
    #filesOf(
        entrypoint: string,
        emitted: string | undefined,
        generated: readonly (OutputChunk | OutputAsset)[],
        compiled: OutputBuild,
        imported: ReadonlyMap<string, ChunkFiles>,
    ): ChunkFiles {
        // start from the entry's chunk
        const directory = `${compiled.output.directory}/`;
        if (emitted === undefined) {
            throw BuildError.of(
                "INVARIANT_BROKEN",
                `emitted entrypoint '${entrypoint}' is missing`,
            );
        }
        const chunks = new Map(
            generated.flatMap((entry) => (entry.type === "chunk" ? [[entry.fileName, entry]] : [])),
        );

        // collect each reached chunk's files, following its imports
        const pending = [emitted.slice(directory.length)];
        const visited = new Set<string>();
        const stylesheets = new Set<string>();
        const assets = new Set<string>();
        for (let file = pending.shift(); file !== undefined; file = pending.shift()) {
            const chunk = chunks.get(file);
            const files = imported.get(file);
            if (chunk !== undefined && !visited.has(file)) {
                visited.add(file);
                for (const stylesheet of files?.stylesheets ?? []) {
                    stylesheets.add(`${directory}${stylesheet}`);
                }
                for (const asset of files?.assets ?? []) {
                    assets.add(`${directory}${asset}`);
                }
                pending.push(...chunk.imports, ...chunk.dynamicImports);
            }
        }

        return { stylesheets: [...stylesheets], assets: [...assets] };
    }

    /** List the dependency specifiers an entry's chunks import, refusing ones nothing provides. */
    #importsOf(entrypoint: string, emitted: string, compiled: OutputBuild): string[] {
        // walk the entry's chunks from its emitted file
        const { inspection } = compiled;
        const chunks = [emitted];
        const visited = new Set<string>();
        const imports = new Set<string>();
        for (const path of chunks) {
            // visit each chunk once
            if (visited.has(path)) {
                continue;
            }
            visited.add(path);
            const chunk = inspection.outputs[path];
            if (!chunk) {
                throw BuildError.of("INVARIANT_BROKEN", `unknown emitted chunk: '${path}'`);
            }

            // follow internal imports and check external ones against the runtime and the dependencies
            for (const imported of chunk.imports) {
                const name = DependencyName.of(imported.path);
                const isDependency = compiled.destack.has(name) || compiled.npm.has(name);
                if (!imported.external) {
                    chunks.push(imported.path);
                } else if (isDependency) {
                    imports.add(imported.path);
                } else if (
                    !PackageModule.isSpecifier(imported.path) &&
                    !isRuntimeModule(imported.path, this.runtime)
                ) {
                    throw BuildError.of(
                        "RUNTIME_MODULE_INVALID",
                        `external import '${imported.path}' of '${entrypoint}' is invalid: not supported on '${this.runtime}'`,
                    );
                }
            }
        }

        return [...imports].toSorted();
    }

    /** Index the source files each package's modules read, following imports from some inputs. */
    #readFiles(sources: string[], inspection: BuildDescription): Map<string, Set<string>> {
        // walk the inputs breadth first
        const visited = new Set<string>();
        const paths = new Map<string, Set<string>>();
        for (const id of sources) {
            // visit each input once
            if (visited.has(id)) {
                continue;
            }
            visited.add(id);
            const input = inspection.inputs[id];
            if (!input) {
                throw BuildError.of("INVARIANT_BROKEN", `unknown source module: '${id}'`);
            }

            // index the input's file under its package
            const owner =
                input.package === undefined
                    ? this.package
                    : inspection.packages[input.package]?.package;
            if (owner === undefined) {
                throw BuildError.of(
                    "INVARIANT_BROKEN",
                    `unknown source package: '${input.package}'`,
                );
            }
            const key = `${owner.name}@${owner.version}`;
            const files = paths.get(key) ?? new Set<string>();
            files.add(modulePath(input.path));
            paths.set(key, files);

            // follow the input's internal imports
            for (const imported of input.imports) {
                if (!imported.external) {
                    sources.push(imported.path);
                }
            }
        }

        return paths;
    }
}

/** Name an entry by its path below the package, its extension dropped but an HTML page's. */
function entryName(directory: string, entry: string): string {
    const path = relativePath(directory, entry);

    return path.endsWith(".html") ? path : path.replace(/\.[^./]+$/u, "");
}

/** Retain each HTML entry's authored bytes under its package path. */
async function retainPages(
    project: Project,
    entries: readonly string[],
    files: Map<string, Uint8Array<ArrayBuffer>>,
): Promise<void> {
    for (const entry of entries.filter((path) => path.endsWith(".html"))) {
        const bytes = await project.environment.files.readFile(entry);
        files.set(relativePath(project.directory, entry), new Uint8Array(bytes));
    }
}

/** Run Vite over a package directory and return the chunks and assets of its one output. */
async function runVite(
    configuration: InlineConfig,
    directory: string,
): Promise<(OutputChunk | OutputAsset)[]> {
    // report a bundler failure as a build failure
    const { build } = await import("vite");
    const generated = await build(configuration).catch((error: unknown) => {
        throw bundleFailureOf(error, directory);
    });
    if (!("output" in generated)) {
        throw BuildError.of("INVARIANT_BROKEN", "expected one Vite output");
    }

    return generated.output;
}

/** Run Rolldown over a package directory and return the chunks and assets it generates. */
async function runRolldown(
    options: RolldownOptions & { readonly output: OutputOptions },
    directory: string,
): Promise<(OutputChunk | OutputAsset)[]> {
    // report a bundler failure as a build failure, closing the bundle either way
    let bundle: Awaited<ReturnType<typeof rolldown>> | undefined;
    try {
        bundle = await rolldown(options);
        const generated = await bundle.generate(options.output);

        return generated.output;
    } catch (error) {
        throw bundleFailureOf(error, directory);
    } finally {
        await bundle?.close();
    }
}

/** Load a server output's stylesheet imports as empty modules, as styles apply in browsers. */
function serverStylePlugin(): Plugin {
    return {
        name: "@destack/build/server-style",
        enforce: "pre",
        resolveId: {
            filter: { id: STYLESHEET },
            handler: () => EMPTY_STYLESHEET,
        },
        load: {
            filter: { id: /^\0destack-empty-stylesheet$/u },
            handler: () => "",
        },
    };
}

/** Flatten Vite plugin options into plugins, leaving out the empty ones. */
async function flattenPlugins(options: readonly PluginOption[]): Promise<Plugin[]> {
    const plugins: Plugin[] = [];
    for (const option of options) {
        const resolved = await option;
        if (Array.isArray(resolved)) {
            plugins.push(...(await flattenPlugins(resolved)));
        } else if (resolved !== false && resolved !== null && resolved !== undefined) {
            plugins.push(resolved);
        }
    }

    return plugins;
}

/** Call a Vite plugin's resolve, load and transform hooks as a Vite server build calls them. */
function serverPlugin(plugin: Plugin): Plugin {
    const { resolveId, load, transform } = plugin;

    return {
        ...plugin,
        ...(resolveId === undefined
            ? {}
            : {
                  resolveId: wrapHook(
                      resolveId,
                      (handler) =>
                          function (source, importer, options) {
                              return handler.call(this, source, importer, {
                                  ...options,
                                  ssr: true,
                              });
                          },
                  ),
              }),
        ...(load === undefined
            ? {}
            : {
                  load: wrapHook(
                      load,
                      (handler) =>
                          function (id, options) {
                              return handler.call(this, id, { ...options, ssr: true });
                          },
                  ),
              }),
        ...(transform === undefined
            ? {}
            : {
                  transform: wrapHook(
                      transform,
                      (handler) =>
                          function (code, id, options) {
                              return handler.call(this, code, id, { ...options, ssr: true });
                          },
                  ),
              }),
    };
}

/** Wrap a hook's handler, whether the hook is the handler itself or an object with its filter. */
function wrapHook<Handler extends (...parameters: never[]) => unknown, Meta>(
    hook: ObjectHook<Handler, Meta>,
    wrap: (handler: Handler) => Handler,
): ObjectHook<Handler, Meta> {
    return typeof hook === "object" ? { ...hook, handler: wrap(hook.handler) } : wrap(hook);
}

/** Fail on Rolldown warnings other than timings, recording timings on the active span. */
function failOnWarning(
    level: LogLevel,
    log: RolldownLog,
    handler: LogOrStringHandler,
    scope: TelemetryScope,
    entries: readonly string[],
): void {
    // record the plugin timings on the compile's span
    if (log.code === PLUGIN_TIMINGS) {
        scope.span.current()?.setAttribute("destack.bundle.plugins", log.message);
    }
    // allow dynamic imports of the library's entries
    else if (log.code === "INEFFECTIVE_DYNAMIC_IMPORT" && isOwnEntry(log, entries)) {
        return;
    }
    // fail on any other warning
    else if (level === "warn") {
        throw BuildError.of("BUNDLE_INVALID", log.message);
    }
    // pass other logs on
    else {
        handler(level, log);
    }
}

/** Report whether an ineffective dynamic import names an entry of the library being compiled. */
function isOwnEntry(log: RolldownLog, entries: readonly string[]): boolean {
    if (log.id !== undefined) {
        return entries.includes(log.id);
    }

    return log.ids?.some((id) => entries.includes(id)) === true;
}

/** Ask an extension to describe an output's bundle. */
function describe(
    extension: BuildExtension,
    compilation: Compilation,
    bundle: Bundle,
): OutputDescription {
    try {
        return extension.describeOutput?.(compilation, bundle) ?? {};
    } catch (cause) {
        throw extensionFailureOf(cause, compilation.directory);
    }
}

/** Add an extension's workloads, views and scenario page to an output, refusing a duplicate. */
function merge(output: PackageOutput, described: OutputDescription): void {
    // add the workloads and the views
    mergeSection("workloads", output.workloads, described.workloads);
    mergeSection("views", output.views, described.views);

    // add the scenario page, refusing a second
    if (described.scenario !== undefined && output.scenario !== undefined) {
        throw BuildError.of("ENTRY_INVALID", "'scenario' entry is invalid: a duplicate");
    } else if (described.scenario !== undefined) {
        output.scenario = described.scenario;
    }
}

/** Add an extension's entries of one section to an output's, refusing a name described twice. */
function mergeSection<Entry>(
    section: string,
    target: Record<string, Entry>,
    entries: Readonly<Record<string, Entry>> | undefined,
): void {
    for (const [name, description] of Object.entries(entries ?? {})) {
        if (Object.hasOwn(target, name)) {
            throw BuildError.of(
                "ENTRY_INVALID",
                `'${section}' entry '${name}' is invalid: a duplicate`,
            );
        }
        target[name] = description;
    }
}

/** Read the files each chunk of a full build imports, as Vite's plugins record them. */
function importedFiles(
    generated: readonly (OutputChunk | OutputAsset)[],
): ReadonlyMap<string, ChunkFiles> {
    return new Map(
        generated.flatMap((entry) =>
            entry.type === "chunk" && entry.viteMetadata !== undefined
                ? [
                      [
                          entry.fileName,
                          {
                              stylesheets: [...entry.viteMetadata.importedCss],
                              assets: [...entry.viteMetadata.importedAssets],
                          },
                      ] as const,
                  ]
                : [],
        ),
    );
}
