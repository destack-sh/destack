import { ModuleTransformer } from "@destack/package/transform";
import type { Program } from "@destack/package/bun";
import { Environment, FileSystemError, type Output, Telemetry } from "@destack/environment";
import { BuildTree, type BuildTreePackage } from "../dependency/tree.ts";
import { createHash } from "node:crypto";
import { dirname, join, relative, resolve, sep } from "node:path";
import { HOST_RUNTIME, PRIMARY_RUNTIMES, type Runtime } from "@destack/package/runtime";
import { fileURLToPath } from "node:url";
import {
    graph,
    type PackageId,
    type PackageVersion,
    type DeclarationDescription,
    PackageJson,
    type SideEffects,
    TEST_EXPORT,
} from "@destack/package";
import {
    Digest,
    found,
    type JsonObject,
    JsonValue,
    present,
    schema,
    Version,
} from "@destack/schema";
import type {
    BuildExtension,
    BundleMode,
    DefinitionModule,
    TransformCache,
} from "@destack/package/build";
import type { BuildContent, PackageOutput } from "@destack/package/manifest";
import { Resolver } from "@destack/package/resolver";
import { BuildEngine } from "./engine.ts";
import type { Toolchain } from "@destack/package/toolchain";
import {
    ConstructorCatalog,
    Evaluation,
    type DeclarationExport,
    PackageCache,
} from "../declaration/index.ts";
import { DeclarationGraph } from "../graph/declaration.ts";
import {
    exportedDeclarations,
    Project,
    readPackageJson,
    type SourceOptions,
} from "../source/index.ts";
import { ModuleOutput, type OutputBuild } from "../compile/output.ts";
import type { BuildWatch } from "../compile/watch.ts";
import { loadExtensions, type LoadedExtension } from "../compile/extension.ts";
import { resolutionPlugin } from "../compile/dependency.ts";
import { DependencyName, DevelopmentPath, OriginPath, PackageModule } from "@destack/package";
import type { EnvironmentOptions, Logger, Plugin, PluginOption, ViteDevServer } from "vite";
import { modulePlugin } from "@destack/package/vite";
import { checkInputs } from "../compile/runtime.ts";
import { Template } from "../template/index.ts";
import { DomainError } from "@destack/error";
import { Catalog } from "@destack/locale";
import { BuildError, extensionFailureOf } from "../error/index.ts";
import { outputsOf, type PackageBuildOptions, type ModuleOptions } from "./build.ts";
import { BuildDirectory } from "./directory.ts";
import { compileCatalogs } from "./catalog.ts";
import { describeGraph } from "../graph/module.ts";
import { ScenarioDeclaration } from "../graph/scenario.ts";
import { type Outline, type OutlineModule, Outliner } from "../outline/outline.ts";
import { HostCache } from "./host-cache.ts";
import {
    type BuildRequest,
    type BuildResponse,
    parseHostMessage,
    readMessages,
    writeMessage,
    type RequestedBuild,
    type IndexedDeclarations,
} from "./message.ts";
import { Console } from "node:console";
import { Writable } from "node:stream";
import { TelemetryScope } from "@destack/telemetry";
import {
    InMemorySpanExporter,
    SimpleSpanProcessor,
    TracerProvider,
} from "@destack/telemetry/trace";
import { OtlpExport } from "@destack/telemetry/otlp";

/** The name of a Vite server's Unix socket, short as macOS bounds socket paths to 104 bytes. */
const SOCKET = "s";
/** The path a page loads development modules below, as an installation origin forwards it. */
const BASE = `${OriginPath.development}/`;

/** The environment Vite serves pages from, which its client connects to. */
const CLIENT_ENVIRONMENT = "client";

/** The modules outlined at once, well under macOS's default limit of 256 open files. */
const OUTLINE_CONCURRENCY = 64;

/** A runner's open stream of an environment's updates. */
interface UpdateStream {
    /** Write an event. */
    readonly write: (text: string) => unknown;
}

/** A runner's call of an environment, as Vite's transport posts it. */
const Call = schema.object({
    type: schema.literal("custom"),
    event: schema.literal("vite:invoke"),
    data: schema.object({
        id: schema.string(),
        name: schema.string(),
        data: schema.array(schema.unknown()),
    }),
});

/** An output a Vite server serves: its runtime, plugins and entries. */
interface ViteOutput {
    /** The runtime the output runs on. */
    readonly runtime: Runtime;
    /** The plugins compiling its modules. */
    readonly plugins: PluginOption[];
    /** The module the output emits for each entrypoint, as its plugins emitted them. */
    readonly entries: ReadonlyMap<string, string>;
}

/** A relative module specifier an emitted chunk imports, statically or dynamically. */
const RELATIVE_IMPORT = /(?:\bfrom\s*|\bimport\s*\(?\s*)["'](\.\.?\/[^"']+)["']/gu;

/** The package this toolchain is released as, which a platform release stamps at its version. */
const TOOLCHAIN = import.meta.destack.package;

/** The Bun output a build compiles for its pages when it ships none, never distributed. */
const PRERENDER_OUTPUT = "prerender";

/** This package's directory, whose dependencies include the tools when running from a workspace. */
const PACKAGE = fileURLToPath(new URL("../..", import.meta.url));

/** What compiling one output reads: the request, projects, declarations and build. */
interface CompileContext {
    /** The requested build. */
    readonly options: RequestedBuild;
    /** Each output's opened project, by output name. */
    readonly projects: ReadonlyMap<string, Project>;
    /** The package's evaluated declarations. */
    readonly declarations: readonly DeclarationExport[];
    /** Read the package's scenarios, each by its name with the module exporting it. */
    readonly definitions: () => Promise<readonly DefinitionModule[]>;
    /** The extensions of the package's dependency closure. */
    readonly extensions: readonly BuildExtension[];
    /** The directory the build writes into. */
    readonly files: BuildDirectory;
    /** The build's cache of files the extensions' transforms derive. */
    readonly cache: TransformCache;
    /** The build's module transformer, stamping each module once across its outputs. */
    readonly transformer: ModuleTransformer;
    /** How the build's outputs bundle. */
    readonly mode: BundleMode;
    /** Whether the build keeps file-watching bundles warm across rebuilds. */
    readonly isWarm: boolean;
}

/** The compiler inside the sandbox, retaining the last package's state across requests. */
export class CompilerWorker implements AsyncDisposable {
    /** The files, process and platform the compiler runs on. */
    readonly environment: Environment<"files" | "process" | "host">;
    /** The tools the compiler resolves named packages from. */
    readonly toolchain: Toolchain;
    /** The last build's module transformer, with the inputs every stamp depends on. */
    #transformed: { readonly inputs: string; readonly transformer: ModuleTransformer } | undefined;
    /** The Destack packages the build tool's dependencies resolve to. */
    readonly #resolver: Resolver;
    /** The modules the compiler shares with the code it loads. */
    readonly #program: Program;
    /** The modules outlines read, kept across builds while each file's digest holds. */
    readonly #modules = new Map<string, OutlineModule>();
    /** The spans of the compiler's steps, recorded for the host. */
    readonly #scope: TelemetryScope;
    /** The build inputs the warm outputs and bundles started from, absent without any. */
    #warm: string | undefined;
    /** The warm outputs of the package in development, by output name, with their inputs. */
    readonly #outputs = new Map<string, { readonly key: string; readonly output: ModuleOutput }>();
    /** The Vite server this compiler runs and the directories it writes, absent while idle. */
    #serving: { readonly vite: ViteDevServer; readonly directories: readonly string[] } | undefined;
    /** The warm bundles of the package's evaluated entries in development, by generated source. */
    readonly #evaluations = new Map<string, BuildWatch>();
    /** The last definitions evaluated, by the transformer's inputs and the modules' digests. */
    #evaluated:
        | {
              readonly key: string;
              readonly scenarios: Promise<readonly ScenarioDeclaration[]>;
          }
        | undefined;
    /** The cache of packages below stored tree roots, which never change. */
    readonly #stored = new PackageCache();
    /** The cache of materialized dependency tree entries by immutable directory path. */
    readonly #treePackages = new Map<string, Promise<BuildTreePackage>>();
    /** The last package's loaded extensions, reused across evaluate, isRendering and build. */
    #extensions: { readonly key: string; readonly loaded: readonly LoadedExtension[] } | undefined;

    /** Compile with a toolchain on an environment, sharing the linked modules. */
    constructor(
        program: Program,
        toolchain: Toolchain,
        environment: Environment<"files" | "process" | "host">,
    ) {
        // keep the environment, the program and the toolchain, then open the resolver
        this.environment = environment;
        this.#program = program;
        this.toolchain = toolchain;
        this.#resolver = new Resolver(environment.files, {
            source: import.meta.destack.package.version,
        });
        this.#scope = TelemetryScope.of(import.meta.destack.package, environment.telemetry);
    }

    /** Open a resolver finding the tree's builds over the engine, else installs. */
    #treeResolver(options: Pick<RequestedBuild, "tree" | "engine" | "versions">): Resolver {
        return BuildEngine.resolver(
            options.engine,
            this.environment.files,
            options.versions,
            options.tree,
        );
    }

    /** Answer the host's requests on stdin with one retained compiler of a toolchain. */
    static async run(
        program: Program,
        toolchain: Toolchain,
        environment: Environment<"files" | "process" | "host">,
    ): Promise<void> {
        // reserve stdout for framed build results and send package logs to diagnostics
        const { stdin, stdout, stderr } = environment.process;
        const diagnostics = new Writable({
            write: (chunk: Uint8Array, _encoding, done: () => void) => {
                stderr.writeSync(chunk);
                done();
            },
        });
        Object.assign(
            globalThis.console,
            new Console({ stdout: diagnostics, stderr: diagnostics }),
            {
                write: (...messages: (string | ArrayBufferView | ArrayBuffer)[]) =>
                    writeDiagnostics(messages, stderr),
            },
        );
        const cache = new HostCache(stdout);

        // collect each request's ended spans, which leave with its answer as an OTLP export
        const ended = new InMemorySpanExporter();
        const tracers = new TracerProvider({
            spanProcessors: [new SimpleSpanProcessor({ exporter: ended })],
        });
        const telemetry = { ...environment.telemetry, tracers };
        const recording = Environment.instrument(environment, telemetry);
        const compiler = new CompilerWorker(program, toolchain, recording);
        const traces = () => {
            const spans = ended.getFinishedSpans();
            ended.reset();

            return OtlpExport.traces(spans).body;
        };

        // tell the host the compiler loaded, then read its messages
        await writeMessage(stdout, { kind: "start" });
        let responding = Promise.resolve();
        for await (const message of readMessages(stdin.readable, parseHostMessage)) {
            // deliver the host's cache answers at once
            if (message.kind === "cached") {
                cache.answer(message);
            }
            // answer the host's requests one at a time
            else {
                responding = responding.then(async () => {
                    // answer it below the host's span, with the spans it ended
                    const parent = Telemetry.extract(new Headers(message.trace), telemetry);
                    const answer = await telemetry.context.with(parent, () =>
                        CompilerWorker.#respond(compiler, message.request, cache, traces),
                    );
                    await writeMessage(stdout, answer);
                });
            }
        }

        // fail the cache requests the host can no longer answer, close the warm work, then finish the requests
        cache.close(BuildError.of("COMPILER_BROKEN", "the host closed the compiler's input"));
        await compiler[Symbol.asyncDispose]();
        await responding;
    }

    /** Index a package from its syntax and its build's declarations: each module's graph file. */
    async index(
        options: SourceOptions & Pick<RequestedBuild, "tree" | "engine">,
        declared: IndexedDeclarations,
    ): Promise<graph.Module[]> {
        // open the package, its declarations and relationships read from its build
        const project = await Project.open(options, this.environment, this.#program);
        const transformer = this.#transformer(options, project.packageJson);
        const graphed = DeclarationGraph.read(declared.declarations, declared.relationships);

        // outline its modules, and read its scenarios
        const { outlines, scenarios } = await this.#definitions(project, transformer);

        // describe each module's graph file
        const source = project.packageJson.package;
        const tests = {
            package: await findPackage("@destack/test", this.#resolver, this.toolchain),
            declarations: outlines.flatMap((outline) => outline.tests),
        };

        return describeGraph(source, outlines, graphed, tests, {
            package: await findPackage("@destack/package", this.#resolver, this.toolchain),
            scenarios,
        });
    }

    /** Outline a package's modules, engine packages from source, and read its scenarios. */
    async #definitions(
        project: Project,
        transformer: ModuleTransformer,
        scenarios?: readonly string[],
    ): Promise<{
        readonly outlines: readonly Outline[];
        readonly scenarios: readonly ScenarioDeclaration[];
    }> {
        // outline each of its modules from their syntax in bounded parallel batches
        const outliner = new Outliner(this.environment, this.#modules, project.resolver);
        const all = await Project.files(project.directory, this.environment.files);
        const files =
            scenarios === undefined
                ? all
                : all.filter((file) => {
                      const path = relative(project.directory, file);

                      return scenarios.some(
                          (filter) =>
                              path === filter ||
                              path.startsWith(`${filter}/`) ||
                              path.includes(filter),
                      );
                  });
        const outlines: Outline[] = [];
        for (let start = 0; start < files.length; start += OUTLINE_CONCURRENCY) {
            const batch = files.slice(start, start + OUTLINE_CONCURRENCY);
            outlines.push(...(await Promise.all(batch.map((file) => outliner.outline(file)))));
        }

        // take the definitions evaluated last while neither the stamps nor a module changed, as a build and its index both read them
        const key = JSON.stringify([
            project.directory,
            this.#transformed?.inputs,
            scenarios,
            outlines.map((outline) => [outline.path, outline.digest]),
        ]);
        if (this.#evaluated?.key === key) {
            return { outlines, scenarios: await this.#evaluated.scenarios };
        }

        // read its scenarios, with the names and descriptions their modules evaluate
        const definitions = outlines.flatMap((outline) => outline.definitions);
        const read = await Promise.all(
            definitions.map((definition) => ScenarioDeclaration.read(definition)),
        );

        // evaluate them, for the next reader of the same inputs too
        const evaluated = Evaluation.definitions(project, read, transformer);
        this.#evaluated = { key, scenarios: evaluated };

        return { outlines, scenarios: await evaluated };
    }

    /** Evaluate a package's declarations from source, on its dependencies' builds. */
    async declarations(
        options: SourceOptions & Pick<RequestedBuild, "tree" | "engine">,
    ): Promise<DeclarationDescription[]> {
        // open the package's source and evaluate its export entries
        const project = await Project.open(options, this.environment, this.#program);
        const catalog = await this.#catalog(options);
        const transformer = this.#transformer(options, project.packageJson);
        const evaluation = await Evaluation.evaluate([project], catalog, { transformer });

        return evaluation.declarations.map((declaration) => declaration.description);
    }

    /** Evaluate a package's declarations, each export entry once, in the first project with it. */
    evaluate(options: RequestedBuild): Promise<Evaluation> {
        return this.#scope.span("destack.compiler.evaluate", {}, () => this.#evaluate(options));
    }

    /** Report whether an extension of the package's closure renders pages of its declarations. */
    async isRendering(
        options: RequestedBuild,
        declarations: readonly DeclarationExport[],
    ): Promise<boolean> {
        // load the closure's extensions, and ask each about the package's own declarations
        const { files: system } = this.environment;
        const engine = BuildEngine.resolver(options.engine, system, options.versions ?? {});
        const [packageJson, tree] = await Promise.all([
            readPackageJson(options.directory, engine),
            BuildTree.read(options.tree, system, options.members ?? [], this.#treePackages),
        ]);
        const loaded = await this.#loadExtensions(options, packageJson, tree, engine.packages);
        const own = CompilerWorker.#own(packageJson, declarations);

        return loaded.some((entry) => entry.extension.prerender?.isRendering(own) === true);
    }

    /** Read the descriptions of a package's own declarations. */
    static #own(
        packageJson: PackageJson,
        declarations: readonly DeclarationExport[],
    ): DeclarationDescription[] {
        return declarations
            .map((declaration) => declaration.description)
            .filter((declaration) => declaration.symbol.package.id === packageJson.package.id);
    }

    /** Open the outputs' projects, then evaluate each export entry once. */
    async #evaluate(options: RequestedBuild): Promise<Evaluation> {
        // skip declaration evaluation when every requested output explicitly compiles no authored exports
        const hasAuthoredExports = Object.values(options.outputs).some(
            (output) => output.entries === undefined || Object.keys(output.entries).length > 0,
        );
        if (!hasAuthoredExports) {
            return { declarations: [], modules: [] };
        }

        // open the outputs' projects with the exports' on the runtime declarations evaluate on
        const engine = BuildEngine.resolver(options.engine, this.environment.files);
        const packageJson = await readPackageJson(options.directory, engine);
        const [primary] = Object.entries(outputsOf(packageJson)).toSorted(
            ([, left], [, right]) =>
                PRIMARY_RUNTIMES.indexOf(left.runtime) - PRIMARY_RUNTIMES.indexOf(right.runtime),
        );
        const opened = await this.#scope.span("destack.compiler.open", {}, () =>
            this.#open({
                ...options,
                outputs: {
                    ...(primary === undefined ? {} : Object.fromEntries([primary])),
                    ...options.outputs,
                },
            }),
        );

        // evaluate each export entry in the first project with it, on warm bundles when kept warm
        const catalog = await this.#catalog(options);
        const evaluated = new Set([opened.primary, ...opened.projects.values()]);
        const { isWarm } = await this.#mode(options);

        return await Evaluation.evaluate([...evaluated.values()], catalog, {
            transformer: opened.transformer,
            extensions: opened.loaded,
            ...(isWarm ? { watches: this.#evaluations } : {}),
        });
    }

    /** Open a build's catalog, sharing its tree's stored roots' cache across builds. */
    async #catalog(
        options: Pick<RequestedBuild, "tree" | "engine" | "versions">,
    ): Promise<ConstructorCatalog> {
        // match each root as the tree places it and as it really lies, as lookups read real paths
        const { files } = this.environment;
        const placed = Object.values(options.tree);
        const real = await Promise.all(placed.map((root) => files.realPath(root)));
        const roots = new Set([...placed, ...real]);

        // take the tree's roots, forgetting the entries of roots it no longer places
        this.#stored.retain(roots);

        return new ConstructorCatalog(this.#treeResolver(options), this.#stored);
    }

    /** Compile a package into a directory, returning any hidden source maps to attach. */
    async build(
        options: RequestedBuild,
        declarations: readonly DeclarationExport[],
        destination: string,
        cache: TransformCache,
    ): Promise<Record<string, string>> {
        // retain the manifests, template and catalogs, then compile every output, a prerender output among them when pages render
        const opened = await this.#open(options, declarations);
        const files = new BuildDirectory(destination, this.environment);
        await retain(opened.primary, files);
        const { mode, isWarm } = await this.#mode(options);
        const compiled = await this.#compile(
            options,
            opened.planned,
            opened.projects,
            declarations,
            opened.extensions,
            files,
            cache,
            opened.transformer,
            mode,
            isWarm,
        );

        // render the extensions' pages from the compiled outputs into the build, distributing no prerender output
        await this.#prerender(opened, compiled.outputs, options.tree, files);
        const internal = compiled.outputs.get(PRERENDER_OUTPUT);
        if (opened.isPrerenderOutput && internal !== undefined) {
            compiled.outputs.set(PRERENDER_OUTPUT, {
                ...internal,
                output: { ...internal.output, emit: false },
            });
        }

        // write the manifest
        const source = opened.primary.packageJson.package;
        const destack = options.versions?.[TOOLCHAIN.name] ?? options.engine.version;
        const requires = CompilerWorker.#requires(
            opened.packageJson,
            compiled.outputs,
            opened.primary.tree,
            BuildEngine.resolver(options.engine, this.environment.files, options.versions),
            destack,
        );
        const described = DeclarationGraph.describe(
            source,
            declarations.map((declaration) => declaration.description),
        );
        const outputs = Object.fromEntries(
            [...compiled.outputs].map(([name, { output }]) => [name, output]),
        );
        const metadata = await this.#describe(
            opened.extensions,
            source,
            described.list(),
            outputs,
            options.tree,
        );
        await files.finish({
            destack,
            package: source,
            role: opened.packageJson.definition.role,
            ...metadata,
            sideEffects: CompilerWorker.#sideEffects(
                opened.packageJson.sideEffects,
                compiled.outputs,
            ),
            outputs,
            requires,
            singletons: opened.packageJson.definition.singletons ?? [],
            declarations: described.list(),
            relationships: described.relationships(),
            interface: opened.extensions.flatMap((extension) => extension.interface ?? []),
            ...(opened.packageJson.definition.build === undefined
                ? {}
                : {
                      extension: await this.#extensionDigest(
                          opened.packageJson.definition.build,
                          compiled.outputs,
                          files.directory,
                      ),
                  }),
        });

        return compiled.maps;
    }

    /** Serve a package's outputs live through their plugins, answering its socket and modules. */
    async serve(
        options: RequestedBuild,
        evaluation: Evaluation,
        cache: TransformCache,
    ): Promise<{ readonly socket: string; readonly modules: string[] }> {
        // read the package's own files its declarations' evaluation loaded
        const { declarations } = evaluation;
        const { files } = this.environment;
        const modules = await this.own(options.directory, evaluation.modules);

        // open the package's outputs in development, stopping the server before
        await this.stopServing();
        const opened = await this.#open(options, declarations);
        const written = await files.realPath(await files.makeTemporaryDirectory("destack-serve-"));
        const sockets = await files.realPath(await files.makeTemporaryDirectory("s-"));
        const context = this.#context(
            options,
            opened.planned,
            opened.projects,
            declarations,
            opened.extensions,
            new BuildDirectory(written, this.environment),
            cache,
            opened.transformer,
            "development",
            true,
        );

        // serve each output as an environment through its own plugins
        const outputs = [...opened.planned].map(([name, output]) => {
            // resolve imports as the output's build does, ahead of its extensions' plugins
            const created = createOutput(name, output, context);
            const resolution = resolutionPlugin(found(opened.projects, name));
            const plugins = [resolution, ...created.plugins()];

            return { runtime: output.runtime, plugins, entries: created.entries };
        });

        // serve the files of the packages it links, such as fonts
        const linked = [...opened.planned.keys()].flatMap((name) =>
            Object.values(found(opened.projects, name).tree.directories),
        );
        const directories = await Promise.all(
            [...new Set(linked)].map((directory) => files.realPath(directory)),
        );
        const socket = join(sockets, SOCKET);
        const vite = await startVite(
            options.directory,
            opened.packageJson.package.name,
            written,
            socket,
            (line) => this.environment.process.stderr.writeSync(`${line}\n`),
            modulePlugin(opened.transformer),
            outputs,
            directories,
        );
        this.#serving = { vite, directories: [written, sockets] };

        // resolve the page's npm modules, which Vite then bundles once
        const { pluginContainer } = present(vite.environments[CLIENT_ENVIRONMENT], "its client");
        for (const [name, { runtime }] of opened.planned) {
            const { tree } = found(opened.projects, name);
            const imports =
                runtime === "browser" ? await tree.imports(runtime, this.environment) : [];
            for (const [directory, specifiers] of imports) {
                const importer = join(directory, "package.json");
                await Promise.all(
                    specifiers.map((each) => pluginContainer.resolveId(each, importer)),
                );
            }
        }

        return { socket, modules };
    }

    /** Select a package's own files among modules, as their real paths name them. */
    async own(directory: string, modules: readonly string[]): Promise<string[]> {
        const below = `${await this.environment.files.realPath(directory)}${sep}`;

        return modules.filter((module) => module.startsWith(below));
    }

    /** Stop the Vite server this compiler runs, removing what it wrote. */
    async stopServing(): Promise<void> {
        // forget the server, then close it and remove its directory
        const serving = this.#serving;
        this.#serving = undefined;
        await serving?.vite.close();
        for (const directory of serving?.directories ?? []) {
            await this.environment.files.remove(directory, { recursive: true });
        }
    }

    /** Digest the modules a build extension's export loads, which its dependents' compiles run. */
    async #extensionDigest(
        build: string,
        outputs: ReadonlyMap<string, Pick<OutputBuild, "output">>,
        directory: string,
    ): Promise<Digest> {
        // find the export's file in the host runtime's output, which dependents' compiles import
        const subpath = build.slice(0, build.indexOf("#"));
        const entry = [...outputs.values()]
            .map(({ output }) => output)
            .find((output) => output.runtime === HOST_RUNTIME && subpath in output.exports)
            ?.exports[subpath]?.path;
        if (entry === undefined) {
            throw BuildError.of(
                "EXTENSION_INVALID",
                `build '${build}' is invalid: missing ${HOST_RUNTIME} output for '${subpath}'`,
            );
        }

        // walk its relative imports through the emitted chunks, hashing each module once
        const hash = createHash("sha256");
        const seen = new Set<string>();
        const pending = [entry];
        for (let path = pending.pop(); path !== undefined; path = pending.pop()) {
            if (!seen.has(path)) {
                seen.add(path);
                const text = await this.environment.files.readTextFile(join(directory, path));
                hash.update(`${path}\0${text}\0`);
                for (const [, specifier] of text.matchAll(RELATIVE_IMPORT)) {
                    pending.push(join(dirname(path), present(specifier, "a relative specifier")));
                }
            }
        }

        return Digest.parse(hash.digest("hex"));
    }

    /** Ask each loaded extension to describe the build's space role, protocols and states. */
    async #describe(
        extensions: readonly BuildExtension[],
        source: PackageVersion,
        declarations: readonly graph.Declaration[],
        outputs: Readonly<Record<string, PackageOutput>>,
        tree: Readonly<Record<string, string>>,
    ): Promise<Partial<Pick<BuildContent, "space" | "protocols">> & Pick<BuildContent, "states">> {
        // collect each extension's build description
        const context = {
            package: source,
            declarations,
            outputs,
            tree,
            environment: this.environment,
        };
        let space: BuildContent["space"];
        const protocols: PackageId[] = [];
        const states: Record<string, JsonObject> = {};
        for (const extension of extensions) {
            const described = await extension.describeBuild?.(context);
            if (described === undefined) {
                continue;
            }
            if (described.space !== undefined) {
                space = described.space;
            }
            if (described.protocols !== undefined) {
                protocols.push(...described.protocols);
            }
            if (described.states !== undefined) {
                Object.assign(states, described.states);
            }
        }

        return {
            ...(space === undefined ? {} : { space }),
            ...(protocols.length === 0 ? {} : { protocols }),
            states,
        };
    }

    /** Read how a build bundles and whether it stays warm, dropping warm state of other inputs. */
    async #mode(options: RequestedBuild): Promise<{
        readonly mode: BundleMode;
        readonly isWarm: boolean;
    }> {
        // retain warm bundles only when requested, keyed by the inputs they start from
        const isWarm = options.isWarm === true;
        const inputs = JSON.stringify([
            options.directory,
            options.dependencies,
            options.tree,
            options.engine,
            options.versions ?? {},
            options.members ?? [],
        ]);
        const warm = isWarm ? inputs : undefined;

        // drop the warm outputs and bundles of other inputs
        if (this.#warm !== undefined && this.#warm !== warm) {
            await this.#drop();
        }
        this.#warm = warm;

        return { mode: options.mode, isWarm };
    }

    /** Stop the warm bundles and outputs, forgetting them. */
    async #drop(): Promise<void> {
        // stop each warm bundle and output, then forget them
        for (const watch of this.#evaluations.values()) {
            await watch[Symbol.asyncDispose]();
        }
        for (const { output } of this.#outputs.values()) {
            await output[Symbol.asyncDispose]();
        }
        this.#evaluations.clear();
        this.#outputs.clear();
    }

    /** Stop the warm bundles, outputs and Vite server, closing their watchers. */
    async [Symbol.asyncDispose](): Promise<void> {
        await this.#drop();
        await this.stopServing();
    }

    /** Take an output kept warm, starting anew once its options or declarations change. */
    async #warmOutput(
        name: string,
        output: ModuleOptions,
        context: CompileContext,
    ): Promise<ModuleOutput> {
        // reuse the output while its options and declarations hold
        const key = JSON.stringify([
            output,
            context.declarations.map((declaration) => declaration.description),
        ]);
        const warm = this.#outputs.get(name);
        if (warm?.key === key) {
            return warm.output;
        }

        // start a new one, stopping the stale one
        await warm?.output[Symbol.asyncDispose]();
        const created = createOutput(name, output, context);
        this.#outputs.set(name, { key, output: created });

        return created;
    }

    /** Plan a package's outputs with its closure's extensions, and open each output's project. */
    async #open(
        options: RequestedBuild,
        declarations: readonly DeclarationExport[] = [],
    ): Promise<{
        readonly packageJson: PackageJson;
        readonly loaded: readonly LoadedExtension[];
        readonly extensions: readonly BuildExtension[];
        readonly rendering: readonly BuildExtension[];
        readonly declarations: readonly DeclarationDescription[];
        readonly isPrerenderOutput: boolean;
        readonly planned: ReadonlyMap<string, ModuleOptions>;
        readonly projects: ReadonlyMap<string, Project>;
        readonly primary: Project;
        readonly transformer: ModuleTransformer;
    }> {
        // plan the outputs with the extensions of the package's dependency closure
        const { files: system } = this.environment;
        const engine = BuildEngine.resolver(options.engine, system, options.versions ?? {});
        const [manifest, tree] = await Promise.all([
            Project.read(options.directory, engine),
            BuildTree.read(options.tree, system, options.members ?? [], this.#treePackages),
        ]);
        const { packageJson } = manifest;
        const loaded = await this.#loadExtensions(options, packageJson, tree, engine.packages);
        const extensions = loaded.map((entry) => entry.extension);
        const own = CompilerWorker.#own(packageJson, declarations);
        const rendering = extensions.filter(
            (extension) => extension.prerender?.isRendering(own) === true,
        );
        const isPrerenderOutput =
            rendering.length > 0 &&
            !Object.values(options.outputs).some((output) => output.runtime === "bun");
        const modules = [...new Set(own.map((declaration) => declaration.symbol.symbol.module))];
        const planned = plan(options.outputs, isPrerenderOutput ? modules : undefined);

        // open each output's project in parallel, sharing the manifest and dependency tree
        const openedProjects = await Promise.all(
            [...planned].map(async ([name, output]) => {
                const isPrerender = isPrerenderOutput && name === PRERENDER_OUTPUT;
                const project = await this.#project(options, output, isPrerender, tree, manifest);

                return [name, project] as const;
            }),
        );
        const projects = new Map<string, Project>(openedProjects);
        const primary = found(projects, CompilerWorker.#primary(planned));
        const transformer = this.#transformer(options, packageJson);

        return {
            packageJson,
            loaded,
            extensions,
            rendering,
            declarations: own,
            isPrerenderOutput,
            planned,
            projects,
            primary,
            transformer,
        };
    }

    /** Load a package's closure extensions, reusing them across evaluate, isRendering and build. */
    async #loadExtensions(
        options: Pick<RequestedBuild, "directory" | "tree" | "engine" | "versions">,
        packageJson: PackageJson,
        tree: BuildTree,
        engine: ReadonlyMap<string, string>,
    ): Promise<readonly LoadedExtension[]> {
        // reuse the last loaded extensions while the manifest, tree and engine hold
        const nonEngineDependencies = Object.keys(packageJson.dependencies)
            .filter((name) => !engine.has(name))
            .toSorted();
        const key = JSON.stringify([
            options.directory,
            options.tree,
            options.engine,
            options.versions ?? {},
            packageJson.engines["destack"] ?? "",
            nonEngineDependencies,
            packageJson.definition.extensions ?? [],
        ]);
        if (this.#extensions?.key === key) {
            return this.#extensions.loaded;
        }
        const loaded = await loadExtensions(
            options.directory,
            packageJson,
            tree,
            this.#treeResolver(options),
            engine,
            this.#resolver,
        );
        this.#extensions = { key, loaded };

        return loaded;
    }

    /** Reuse the last build's module transformer while the stamps' inputs stay the same. */
    #transformer(
        options: Pick<RequestedBuild, "tree" | "engine" | "versions">,
        packageJson: PackageJson,
    ): ModuleTransformer {
        // key the stamps by the dependency builds, the engine, the release versions and the manifests
        const inputs = JSON.stringify([
            options.tree,
            options.engine,
            options.versions ?? {},
            packageJson,
        ]);
        if (this.#transformed?.inputs !== inputs) {
            const transformer = new ModuleTransformer({ resolver: this.#treeResolver(options) });
            this.#transformed = { inputs, transformer };
        }

        return this.#transformed.transformer;
    }

    /** Open the package with an output's entries. */
    #project(
        options: RequestedBuild,
        output: ModuleOptions,
        isPrerender = false,
        tree?: BuildTree,
        manifest?: { readonly directory: string; readonly packageJson: PackageJson },
    ): Promise<Project> {
        return Project.open(
            {
                directory: options.directory,
                runtime: output.runtime,
                ...(output.entries === undefined ? {} : { entries: output.entries }),
                isPrerender,
                ...(options.versions === undefined ? {} : { versions: options.versions }),
                ...(options.members === undefined ? {} : { members: options.members }),
                tree: tree ?? options.tree,
                engine: options.engine,
                ...(manifest === undefined ? {} : { manifest }),
            },
            this.environment,
            this.#program,
        );
    }

    /** Read a package's side effects as its build's paths: its globs, and the chunks they match. */
    static #sideEffects(
        declared: SideEffects,
        outputs: ReadonlyMap<string, Pick<OutputBuild, "effectful">>,
    ): SideEffects {
        // keep every module or none, else add the chunks of the modules the globs match
        const chunks = [...outputs.values()].flatMap(({ effectful }) => [...effectful]);

        return typeof declared === "boolean"
            ? declared
            : [...new Set([...declared, ...chunks])].toSorted();
    }

    /** Pick the output whose program reads the whole source, by the runtime declarations run on. */
    static #primary(planned: ReadonlyMap<string, ModuleOptions>): string {
        // prefer Bun, where declarations evaluate, then workerd, then the browser
        const outputs = [...planned].toSorted(
            ([, left], [, right]) =>
                PRIMARY_RUNTIMES.indexOf(left.runtime) - PRIMARY_RUNTIMES.indexOf(right.runtime),
        );

        return present(outputs[0], "a planned output")[0];
    }

    /** Gather the context outputs compile with. */
    #context(
        options: RequestedBuild,
        planned: ReadonlyMap<string, ModuleOptions>,
        projects: ReadonlyMap<string, Project>,
        declarations: readonly DeclarationExport[],
        extensions: readonly BuildExtension[],
        files: BuildDirectory,
        cache: TransformCache,
        transformer: ModuleTransformer,
        mode: BundleMode,
        isWarm: boolean,
    ): CompileContext {
        // read the package's scenarios once, when an extension first asks for them
        const primary = found(projects, CompilerWorker.#primary(planned));
        const located = (each: ScenarioDeclaration): DefinitionModule => ({
            name: each.name,
            file: join(primary.directory, each.source.file),
            export: each.symbol,
        });
        const definitions = async () => {
            const { scenarios } = await this.#definitions(primary, transformer, options.scenarios);

            return scenarios.map(located);
        };

        return {
            options,
            projects,
            declarations,
            definitions,
            extensions,
            files,
            cache,
            transformer,
            mode,
            isWarm,
        };
    }

    /** Compile each output at once, joining their dependencies. */
    async #compile(
        options: RequestedBuild,
        planned: ReadonlyMap<string, ModuleOptions>,
        projects: ReadonlyMap<string, Project>,
        declarations: readonly DeclarationExport[],
        extensions: readonly BuildExtension[],
        files: BuildDirectory,
        cache: TransformCache,
        transformer: ModuleTransformer,
        mode: BundleMode,
        isWarm: boolean,
    ): Promise<{
        outputs: Map<
            string,
            Pick<OutputBuild, "output" | "inspection" | "destack" | "npm" | "effectful">
        >;
        maps: Record<string, string>;
    }> {
        // compile every output at once
        const context = this.#context(
            options,
            planned,
            projects,
            declarations,
            extensions,
            files,
            cache,
            transformer,
            mode,
            isWarm,
        );
        const compiled = await Promise.all(
            [...planned].map(async ([name, output]) => {
                const built = await this.#module(name, output, context);

                return [name, built] as const;
            }),
        );

        // collect each output's description and every source map
        const outputs = new Map(compiled);
        const maps: Record<string, string> = {};
        for (const [, entry] of compiled) {
            for (const [generated, map] of entry.maps) {
                maps[generated] = map;
            }
        }

        return { outputs, maps };
    }

    /** List the packages a build requires: the imported ones and the declared ones. */
    static #requires(
        packageJson: PackageJson,
        outputs: ReadonlyMap<string, Pick<OutputBuild, "destack" | "npm">>,
        tree: BuildTree,
        engine: Resolver,
        destack: string,
    ): Record<string, string> {
        // take the imports of every output but the prerender one, which never ships
        const imported = new Set(
            [...outputs].flatMap(([name, output]) =>
                name === PRERENDER_OUTPUT ? [] : [...output.destack, ...output.npm],
            ),
        );

        // keep the imported packages, and the declared Destack ones the tree builds on
        const declared = Object.entries(PackageJson.ranges(packageJson)).filter(
            ([name]) =>
                imported.has(name) ||
                (tree.ids.has(name) && !PackageJson.isOptional(packageJson, name)),
        );

        // keep the engine packages its outputs import at the engine's range, generated modules' among them
        const range = packageJson.engines["destack"];
        const engined =
            range === undefined
                ? []
                : [...imported]
                      .filter((name) => engine.packages.has(name))
                      .map((name) => [name, range] as const);

        // add the fixture apps the scenario page imports
        const fixtures = Object.entries(packageJson.devDependencies ?? {}).filter(
            ([name]) => imported.has(name) && tree.ids.has(name),
        );

        // refuse a range without the building engine
        if (range !== undefined && !Version.meets(destack, range)) {
            throw BuildError.of(
                "MANIFEST_INVALID",
                `package '${packageJson.package.name}' is invalid: requires Destack '${range}', built with '${destack}'`,
            );
        }

        // require each engine package at the version built with or later
        const required = [...engined, ...declared, ...fixtures].map(([name, spec]) => {
            const isEngined = range !== undefined && engine.packages.has(name);

            return [name, isEngined ? Version.narrow(spec, engine.version(name)) : spec] as const;
        });

        return Object.fromEntries(required);
    }

    /** Compile a module output with the extensions' plugins and write its files. */
    #module(
        name: string,
        output: ModuleOptions,
        context: CompileContext,
    ): Promise<
        Pick<OutputBuild, "output" | "inspection" | "destack" | "npm" | "effectful" | "maps">
    > {
        const attributes = {
            "destack.package.directory": context.options.directory,
            "destack.compiler.output": name,
            "destack.runtime": output.runtime,
        };

        return this.#scope.span("destack.compiler.compile", attributes, () =>
            this.#compileModule(name, output, context),
        );
    }

    /** Compile an output, write its files and check the runtime of each module it loads. */
    async #compileModule(
        name: string,
        output: ModuleOptions,
        context: CompileContext,
    ): Promise<
        Pick<OutputBuild, "output" | "inspection" | "destack" | "npm" | "effectful" | "maps">
    > {
        // compile the output, kept warm when requested, and write its files
        const { options, files } = context;
        const compilation = context.isWarm
            ? await this.#warmOutput(name, output, context)
            : createOutput(name, output, context);
        const compiled = await compilation.compile(options.dependencies, files);
        await writeFiles(compiled.files, files);
        // check the runtime of each module a shipped output loads, as the prerender output ships none
        if (name !== PRERENDER_OUTPUT) {
            checkInputs(compiled.inspection, compilation.runtime);
        }

        return compiled;
    }

    /** Render the extensions' pages from the compiled outputs, their dependency builds linked. */
    async #prerender(
        opened: {
            readonly primary: Project;
            readonly rendering: readonly BuildExtension[];
            readonly declarations: readonly DeclarationDescription[];
        },
        outputs: ReadonlyMap<string, Pick<OutputBuild, "output" | "npm">>,
        tree: RequestedBuild["tree"],
        files: BuildDirectory,
    ): Promise<void> {
        // leave a build no extension renders pages of
        const { rendering } = opened;
        if (rendering.length === 0) {
            return;
        }

        // render in the prerender span
        await this.#scope.span("destack.compiler.prerender", {}, () =>
            this.#render(opened, outputs, tree, files),
        );
    }

    /** Link the dependency builds and npm packages, then write each extension's pages. */
    async #render(
        opened: {
            readonly primary: Project;
            readonly rendering: readonly BuildExtension[];
            readonly declarations: readonly DeclarationDescription[];
        },
        outputs: ReadonlyMap<string, Pick<OutputBuild, "output" | "npm">>,
        tree: RequestedBuild["tree"],
        files: BuildDirectory,
    ): Promise<void> {
        // read the extensions rendering pages
        const { rendering } = opened;

        // link the dependency builds and the outputs' npm packages, as installed beside the package
        const { files: system } = this.environment;
        const modules = join(files.directory, "node_modules");
        const linked = await BuildTree.read(tree, system, [], this.#treePackages);
        await linked.link(modules, system);
        const npm = new Set([...outputs.values()].flatMap((output) => [...output.npm]));
        for (const name of [...npm].filter((each) => linked.directories[each] === undefined)) {
            const installed = await system
                .realPath(join(opened.primary.directory, "node_modules", name))
                .catch(FileSystemError.absent);
            if (installed === undefined) {
                throw BuildError.of(
                    "DEPENDENCY_INVALID",
                    `npm package '${name}' is invalid: renders the pages but is not installed beside the package`,
                );
            }
            await system.mkdir(dirname(join(modules, name)), { recursive: true });
            await system.symlink(installed, join(modules, name));
        }

        // write the package, the built package.json and its catalogs while the pages render
        const owner = opened.primary.packageJson.package;
        const catalogs = [...files.retained].filter(([path]) => Catalog.isPath(path));
        const decoder = new TextDecoder();
        const translated = [
            ...catalogs.map(([, bytes]) => Catalog.parse(JSON.parse(decoder.decode(bytes)))),
            ...(await linked.catalogs(system)),
        ];
        const released = [
            [join(files.directory, "package.json"), await builtManifest(opened.primary)],
            [
                join(files.directory, PackageModule.path),
                new TextEncoder().encode(PackageModule.source(owner)),
            ],
            ...catalogs.map(([path, bytes]) => [join(files.directory, path), bytes] as const),
        ] as const;
        for (const [path, bytes] of released) {
            await system.mkdir(dirname(path), { recursive: true });
            await system.writeFile(path, bytes);
        }

        // render and write the pages
        try {
            const context = {
                package: owner,
                directory: opened.primary.directory,
                build: files.directory,
                catalogs: translated,
                declarations: opened.declarations,
                outputs: Object.fromEntries(
                    [...outputs].map(([name, { output }]) => [name, output]),
                ),
                environment: this.environment,
            };
            for (const extension of rendering) {
                let pages: ReadonlyMap<string, Uint8Array<ArrayBuffer>>;
                try {
                    pages = (await extension.prerender?.render(context)) ?? new Map();
                } catch (cause) {
                    throw extensionFailureOf(cause, context.directory);
                }
                for (const [path, bytes] of pages) {
                    await files.write(path, bytes);
                }
            }
        } finally {
            await system.remove(modules, { recursive: true });
            for (const [path] of released) {
                await system.remove(path, { force: true });
            }
        }
    }

    /** Run one request, answering its result or its failure. */
    static async #respond(
        compiler: CompilerWorker,
        request: BuildRequest,
        cache: TransformCache,
        traces: () => unknown,
    ): Promise<BuildResponse> {
        try {
            // stop serving
            if (request.kind === "stop") {
                await compiler.stopServing();

                return { kind: "result", result: { kind: "stop" }, traces: traces() };
            }

            // build the package on declarations evaluated before
            if (request.kind === "compile") {
                const { options, declarations, destination } = request;
                const maps = await compiler.build(options, declarations, destination, cache);

                return {
                    kind: "result",
                    result: {
                        kind: "build",
                        declarations: [...declarations],
                        ...(Object.keys(maps).length === 0 ? {} : { maps }),
                    },
                    traces: traces(),
                };
            }
            // evaluate the package's declarations again, as its server evaluated them
            else if (request.kind === "evaluate") {
                const { declarations, modules } = await compiler.evaluate(request.options);
                const own = await compiler.own(request.options.directory, modules);
                const isRendering = await compiler.isRendering(request.options, declarations);

                return {
                    kind: "result",
                    result: {
                        kind: "evaluate",
                        modules: own,
                        declarations: [...declarations],
                        isRendering,
                    },
                    traces: traces(),
                };
            }
            // serve the package's sources live, evaluating its declarations first
            else if (request.kind === "serve") {
                const evaluation = await compiler.evaluate(request.options);
                const { declarations } = evaluation;
                const { socket, modules } = await compiler.serve(
                    request.options,
                    evaluation,
                    cache,
                );

                return {
                    kind: "result",
                    result: { kind: "serve", socket, modules, declarations: [...declarations] },
                    traces: traces(),
                };
            }
            // index the package's code and write its graph to disk
            else if (request.kind === "index") {
                const modules = await compiler.index(request.options, request.declared);
                await compiler.environment.files.writeTextFile(
                    request.destination,
                    JSON.stringify(modules),
                );

                return {
                    kind: "result",
                    result: { kind: "index" },
                    traces: traces(),
                };
            }
            // evaluate the package's declarations from source
            else {
                const declarations = await compiler.declarations(request.options);

                return {
                    kind: "result",
                    result: { kind: "declarations", declarations },
                    traces: traces(),
                };
            }
        } catch (error) {
            return { kind: "result", error: describeFailure(error), traces: traces() };
        }
    }
}

/** Read a source's package.json as built: without its version and its test layer. */
async function builtManifest(project: Project): Promise<Uint8Array<ArrayBuffer>> {
    // read the authored manifest and its exports
    const path = resolve(project.directory, "package.json");
    const authored = await project.environment.files.readTextFile(path);
    const {
        version: _version,
        imports,
        ...manifest
    } = schema.jsonObject().parse(JSON.parse(authored));
    const exports = schema.jsonObject().parse(manifest["exports"]);

    // list the shipped exports, and the package module a release writes
    const shipped = Object.fromEntries(
        Object.entries(exports).filter(([name]) => name !== TEST_EXPORT),
    );
    const built = {
        ...manifest,
        exports: shipped,
        imports: {
            ...JsonValue.object(imports ?? {}),
            [PackageModule.specifier(project.packageJson.package.id)]: `./${PackageModule.path}`,
        },
    };

    return new TextEncoder().encode(`${JSON.stringify(built, null, 4)}\n`);
}

/** Plan the requested module outputs and the prerender output, refusing invalid plans. */
function plan(
    requests: PackageBuildOptions["outputs"],
    prerendering: readonly string[] | undefined,
): Map<string, ModuleOptions> {
    // refuse an invalid name
    for (const name of Object.keys(requests)) {
        if (!/^[a-z][a-z0-9-]*$/u.test(name)) {
            throw BuildError.of(
                "OUTPUT_INVALID",
                `output name '${name}' is invalid: must be a valid name`,
            );
        }
    }

    // refuse the prerender output's name, then add it when pages render and the build ships no Bun output
    const planned = new Map(Object.entries(requests));
    if (planned.has(PRERENDER_OUTPUT)) {
        throw BuildError.of(
            "OUTPUT_INVALID",
            `output '${PRERENDER_OUTPUT}' is invalid: the build's prerender output`,
        );
    }
    if (prerendering !== undefined) {
        const entries = Object.fromEntries(prerendering.map((module) => [`./${module}`, module]));
        planned.set(PRERENDER_OUTPUT, { kind: "module", runtime: "bun", entries });
    }

    // require at least one output
    if (!planned.size) {
        throw BuildError.of(
            "OUTPUT_INVALID",
            "build output set is invalid: a build requires at least one output",
        );
    }

    return planned;
}

/** Create the compilation of one planned output. */
function createOutput(name: string, output: ModuleOptions, context: CompileContext): ModuleOutput {
    // take the package's declarations the output's own exports make, beside its dependencies'
    const project = found(context.projects, name);
    const exported = new Set(Object.values(project.exports));
    const own = project.packageJson.package.id;
    const declarations = context.declarations.filter(
        (declaration) =>
            declaration.description.symbol.package.id !== own || exported.has(declaration.file),
    );

    return new ModuleOutput(
        name,
        output,
        context.mode,
        project,
        declarations,
        context.definitions,
        context.extensions,
        context.cache,
        context.transformer,
        context.isWarm,
        context.options.isMapped === true,
    );
}

/** Retain the package's template assets, manifests and catalogs before compiling. */
async function retain(project: Project, files: BuildDirectory): Promise<void> {
    // retain template assets, leaving package.json to its release's copy below
    if (project.packageJson.definition.template) {
        const template = await Template.read(project.directory, project.environment.files);
        for (const [path, bytes] of template.files) {
            if (path !== "package.json") {
                files.retain(path, new Uint8Array(bytes));
            }
        }
    }

    // retain the authored package declarations, package.json at the version the build releases
    files.retain("package.json", await builtManifest(project));
    const system = project.environment.files;
    files.retain("destack.json", await system.readFile(resolve(project.directory, "destack.json")));

    // retain the declaration files the package exports, whichever outputs it builds
    for (const path of exportedDeclarations(project.packageJson)) {
        files.retain(path, await system.readFile(resolve(project.directory, path)));
    }

    // retain the package's catalogs
    const owner = project.packageJson.package.id;
    for (const [path, bytes] of await compileCatalogs(project.directory, owner, system)) {
        files.retain(path, bytes);
    }
}

/** Write a compiled output's files into its build directory. */
async function writeFiles(
    generated: ReadonlyMap<string, Uint8Array<ArrayBuffer>>,
    files: BuildDirectory,
): Promise<void> {
    for (const [path, bytes] of generated) {
        await files.write(path, bytes);
    }
}

/** Read the identity of a Destack package among the build tool's dependencies. */
async function findPackage(
    name: string,
    resolver: Resolver,
    toolchain: Toolchain,
): Promise<PackageVersion> {
    // find the package among the tools, refusing a missing one
    const directory = toolchain.locate([name], PACKAGE);
    const scope = await resolver.package(directory);
    const definition = scope === undefined ? undefined : await resolver.definition(scope.directory);
    if (scope === undefined || definition === undefined) {
        throw BuildError.of("INVARIANT_BROKEN", `missing Destack package: '${name}'`);
    }

    return { id: definition.id, name: scope.name, version: scope.version };
}

/** Describe a failure for the host, with a build failure's reason, its cause and its stack. */
function describeFailure(error: unknown): Extract<BuildResponse, { error: object }>["error"] {
    // describe a thrown value that is no error by its text
    if (!(error instanceof Error)) {
        const failure = BuildError.of("INVARIANT_BROKEN", String(error));

        return { failure: failure.toCallError(), audience: failure.audience };
    }

    // keep a family's failure with its audience, and report anything else as an internal fault
    const failure = DomainError.is(error)
        ? error
        : BuildError.of("INVARIANT_BROKEN", error.message);

    return {
        failure: failure.toCallError(),
        audience: failure.audience,
        cause: cloneableCause(error.cause),
        ...(error.stack === undefined ? {} : { stack: error.stack }),
    };
}

/** Serialize a failure's cause for the message, its text when it cannot be cloned. */
function cloneableCause(cause: unknown): unknown {
    try {
        return structuredClone(cause);
    } catch (error) {
        if (!(error instanceof DOMException && error.name === "DataCloneError")) {
            throw error;
        }

        return cause instanceof Error ? cause.message : String(cause);
    }
}

/** Write console output to diagnostics, returning the bytes written. */
function writeDiagnostics(
    messages: readonly (string | ArrayBufferView | ArrayBuffer)[],
    stderr: Output,
): number {
    // write at once, as the console's write answers the bytes written
    const bytes = Buffer.concat(messages.map((message) => toBuffer(message)));
    stderr.writeSync(bytes);

    return bytes.length;
}

/** View console output as bytes. */
function toBuffer(message: string | ArrayBufferView | ArrayBuffer): Buffer {
    // encode text
    if (typeof message === "string") {
        return Buffer.from(message);
    }
    // view a typed array's bytes
    else if (ArrayBuffer.isView(message)) {
        return Buffer.from(message.buffer, message.byteOffset, message.byteLength);
    }
    // view a buffer's bytes
    else {
        return Buffer.from(message);
    }
}

/** Read the environment an output runtime runs in: the client for a browser, else its own. */
function environmentOf(runtime: Runtime): string {
    return runtime === "browser" ? CLIENT_ENVIRONMENT : runtime;
}

/** Start Vite over a package directory, each output an environment, on a Unix socket. */
async function startVite(
    directory: string,
    name: string,
    cache: string,
    socket: string,
    log: (line: string) => void,
    shared: PluginOption,
    outputs: readonly ViteOutput[],
    directories: readonly string[],
): Promise<ViteDevServer> {
    // scope each output's plugins to its environment, the server runtimes running modules
    const environments: Record<string, EnvironmentOptions> = {};
    const subscribers = new Map<string, Set<UpdateStream>>();
    const plugins: PluginOption[] = [externalsPlugin(name), shared, invokePlugin(subscribers)];
    for (const output of outputs) {
        const environment = environmentOf(output.runtime);
        environments[environment] =
            environment === CLIENT_ENVIRONMENT
                ? {}
                : {
                      consumer: "server",
                      resolve: { external: true, builtins: [/^node:/u, /^bun:/u] },
                  };
        const scoped = await flattenPlugins([...output.plugins, entriesPlugin(output.entries)]);
        plugins.push(...scoped.map((plugin) => scopePlugin(plugin, environment)));
    }

    // serve the package's sources through them, with hot updates
    const { createServer, searchForWorkspaceRoot } = await import("vite");
    const vite = await createServer({
        root: directory,
        base: BASE,
        cacheDir: cache,
        configFile: false,
        logLevel: "info",
        customLogger: viteLogger(log),
        appType: "custom",
        server: { hmr: true, fs: { allow: [searchForWorkspaceRoot(directory), ...directories] } },
        environments,
        plugins,
    });

    // listen on the Unix socket, its hot updates on the same server
    const server = present(vite.httpServer, "the development server's HTTP server");
    const listening = Promise.withResolvers<void>();
    server.once("error", listening.reject);
    server.listen(socket, () => listening.resolve());
    await listening.promise;

    return vite;
}

/** Log Vite's messages to a line writer instead of standard output. */
function viteLogger(log: (line: string) => void): Logger {
    // write every level as a line
    const warned = new Set<string>();
    const errored = new Set<string>();
    const logger: Logger = {
        hasWarned: false,
        info: (message) => log(message),
        warn: (message) => {
            logger.hasWarned = true;
            log(message);
        },
        warnOnce: (message) => {
            if (!warned.has(message)) {
                warned.add(message);
                logger.warn(message);
            }
        },
        error: (message) => {
            errored.add(message);
            log(message);
        },
        clearScreen: () => undefined,
        hasErrorLogged: (error) => errored.has(error.message),
    };

    return logger;
}

/** Flatten plugin options into plugins. */
async function flattenPlugins(options: readonly PluginOption[]): Promise<Plugin[]> {
    const plugins: Plugin[] = [];
    for (const option of options) {
        // flatten arrays, skip empty options
        const resolved = await option;
        if (Array.isArray(resolved)) {
            plugins.push(...(await flattenPlugins(resolved)));
        } else if (resolved !== null && resolved !== undefined && resolved !== false) {
            plugins.push(resolved);
        }
    }

    return plugins;
}

/** Apply a plugin to one environment. */
function scopePlugin(plugin: Plugin, environment: string): Plugin {
    // keep the plugin's own condition
    const applies = plugin.applyToEnvironment;

    return {
        ...plugin,
        applyToEnvironment: (each) =>
            each.name === environment && (applies === undefined || applies(each)),
    };
}

/** Keep every other package's module external by its specifier, as a release build does. */
function externalsPlugin(name: string): Plugin {
    return {
        name: "destack:externals",
        enforce: "pre",
        applyToEnvironment: (environment) => environment.name !== CLIENT_ENVIRONMENT,
        resolveId(id) {
            // keep other packages external
            const isOwn =
                id.startsWith(".") ||
                id.startsWith("/") ||
                id.startsWith("\0") ||
                id.startsWith("virtual:") ||
                id.startsWith("#") ||
                id.startsWith(DevelopmentPath.entry) ||
                DependencyName.of(id) === name;

            return isOwn ? null : { id, external: true };
        },
    };
}

/** Resolve each entrypoint's module, as a runner imports it. */
function entriesPlugin(entries: ReadonlyMap<string, string>): Plugin {
    return {
        name: "destack:entries",
        async resolveId(id, importer) {
            // resolve the emitted module, refusing an entrypoint the output emits none for
            if (!id.startsWith(DevelopmentPath.entry)) {
                return null;
            }
            const entrypoint = id.slice(DevelopmentPath.entry.length);
            const module = entries.get(entrypoint);
            if (module === undefined) {
                throw new TypeError(
                    `entrypoint '${entrypoint}' not found: the output emits no module for it`,
                );
            }

            return await this.resolve(module, importer, { skipSelf: true });
        },
    };
}

/** Answer runners' invocations of an environment, and stream each update of its modules. */
function invokePlugin(subscribers: Map<string, Set<UpdateStream>>): Plugin {
    return {
        name: "destack:invoke",
        hotUpdate() {
            // notify the environment's runners
            const { name } = this.environment;
            if (name === CLIENT_ENVIRONMENT) {
                return;
            }
            for (const response of subscribers.get(name) ?? []) {
                response.write("data: update\n\n");
            }

            return [];
        },
        configureServer(server) {
            // stream an environment's updates to each runner until it disconnects
            const events = `${BASE}${DevelopmentPath.events}`;
            server.middlewares.use((request, response, next) => {
                // pass on requests for other paths
                const url = request.url ?? "";
                if (request.method !== "GET" || !url.startsWith(events)) {
                    next();

                    return;
                }

                // hold the stream open, writing each update until the runner disconnects
                const name = url.slice(events.length);
                const listening = subscribers.get(name) ?? new Set<UpdateStream>();
                subscribers.set(name, listening);
                listening.add(response);
                response.writeHead(200, {
                    "content-type": "text/event-stream",
                    "cache-control": "no-store",
                });
                response.write(": open\n\n");
                request.on("close", () => listening.delete(response));
            });

            // pass each posted payload to the named environment's hot channel
            const prefix = `${BASE}${DevelopmentPath.invoke}`;
            server.middlewares.use((request, response, next) => {
                // pass on requests for other paths
                const url = request.url ?? "";
                if (request.method !== "POST" || !url.startsWith(prefix)) {
                    next();

                    return;
                }
                // answer the named environment's invocation
                const environment = server.environments[url.slice(prefix.length)];
                void (async () => {
                    // read the payload, then answer the invocation's result
                    const chunks: Uint8Array[] = [];
                    for await (const chunk of request) {
                        if (chunk instanceof Uint8Array) {
                            chunks.push(chunk);
                        }
                    }
                    const payload = Call.parse(JSON.parse(Buffer.concat(chunks).toString()));
                    const answered =
                        environment === undefined
                            ? { error: { message: `environment '${url}' not found` } }
                            : await environment.hot.handleInvoke(payload);
                    response.setHeader("content-type", "application/json");
                    response.end(JSON.stringify(answered));
                })().catch(next);
            });
        },
    };
}
