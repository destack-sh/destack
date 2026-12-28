import { Failure } from "@destack/error";
import { Digest, present, schema } from "@destack/schema";
import { TelemetryScope } from "@destack/telemetry";
import type { Program } from "@destack/package/bun";
import { dirname, join, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { stripVTControlCharacters } from "node:util";
import { SourceTextModule, SyntheticModule } from "node:vm";
import {
    type InputOptions,
    type OutputAsset,
    type OutputChunk,
    type Plugin,
    rolldown,
} from "rolldown";
import { transform } from "rolldown/utils";
import {
    DeclarationDescription,
    DeclarationSite,
    DependencyName,
    graph,
    PackageVersion,
    PackageJson,
} from "@destack/package";
import { DECLARED_MODULE } from "@destack/package/transform";
import type { FunctionExport } from "./declaration.ts";
import type { ScenarioDeclaration, ScenarioOutline } from "../graph/scenario.ts";
import { ScenarioDescription } from "@destack/scenario";
import type { ConstructorCatalog, ConstructorKind } from "./catalog.ts";
import type { Project } from "../source/index.ts";
import { modulePlugin } from "@destack/package/vite";
import type { ModuleTransformer } from "@destack/package/transform";
import { BuildError, bundleFailureOf } from "../error/index.ts";
import { stringifyDescription } from "../build/serialization.ts";
import { type PluginOption, runtimeConditions } from "@destack/package/build";
import { isHostModule } from "@destack/package/bun";
import { HOST_RUNTIME, WORKERD_SCHEME } from "@destack/package/runtime";
import { selectExport } from "../source/source.ts";
import { loadExtensions, type LoadedExtension, transformPlugins } from "../compile/extension.ts";
import { assetPlugin } from "../compile/asset.ts";
import { BundleRecorder } from "../compile/recorder.ts";
import { BuildWatch } from "../compile/watch.ts";

/** An installed JavaScript module, imported as the host loads it, without a query such as ?url. */
const INSTALLED_MODULE = /\.[cm]?js$/u;
/** A stylesheet, which declarations evaluate without. */
const STYLESHEET = /\.css(?:\?.*)?$/u;
/** The prefix of the module standing in for a workerd module, which the host lacks. */
const UNAVAILABLE_PREFIX = "\0destack-unavailable:";
/** The identifier of the generated entry. */
const ENTRY = "\0destack-declarations";

/** The output of a generated entry: one module, run in place. */
const ENTRY_OUTPUT = { format: "esm", codeSplitting: false } as const;
/** The resolved identifier of the declaration recorder inside the evaluation. */
const RECORDER = `\0${DECLARED_MODULE}`;

/** The recorder collecting each declaration with the site of its constructor's call. */
const RECORDER_SOURCE = [
    "export const declared = [];",
    "export const declare = (value, site) => (declared.push([value, site]), value);",
    "",
].join("\n");

/** The exports of the generated entry. */
const EvaluatedEntry = schema.object({
    /** The namespace of each export entry, in the order of the package's export paths. */
    entries: schema.array(schema.record(schema.string(), schema.unknown())),
    /** Each declaration the package's modules constructed, with its site. */
    recorded: schema.array(schema.tuple([schema.unknown(), schema.unknown()])),
    /** The functions of each constructor kind, aligned with the catalog's kinds. */
    functions: schema.array(
        schema.object({
            describe: schema.unknown(),
            vocabulary: schema.unknown(),
            symbols: schema.unknown(),
            provides: schema.unknown(),
        }),
    ),
});
/** The exports of the generated entry. */
type EvaluatedEntry = schema.Infer<typeof EvaluatedEntry>;

/** The exports of the generated scenarios entry. */
const EvaluatedDefinitions = schema.object({
    /** The name of each scenario, as its module qualifies it. */
    names: schema.array(schema.string()),
    /** The description of each scenario, as its module evaluates it. */
    descriptions: schema.array(ScenarioDescription.omit({ interaction: true })),
});

/** The name a description gives its declaration. */
const DescriptionName = schema.looseObject({ name: schema.string() });

/** The terms a kind's vocabulary defines for a declaration, by name. */
const Terms = schema.record(schema.string(), schema.unknown());

/** The symbols a kind derives for a declaration. */
const Symbols = schema.array(graph.MemberSymbol);

/** What a kind's declaration provides to other packages. */
const Provided = DeclarationDescription.shape.provides.unwrap();

/** A package's export of a declaration, described by one of its constructor's kinds. */
export const DeclarationExport = schema.object({
    /** The description. */
    description: DeclarationDescription,
    /** The absolute module exporting it. */
    file: schema.string(),
    /** The name it is exported under. */
    export: schema.string(),
});
/** A package's export of a declaration, described by one of its constructor's kinds. */
export type DeclarationExport = schema.Infer<typeof DeclarationExport>;

/** How an evaluation runs modules. */
export interface EvaluationOptions {
    /** The build's module transformer, which its compilations reuse. */
    readonly transformer: ModuleTransformer;
    /** The warm bundles of a package in development, by generated entry, absent in a release. */
    readonly watches?: Map<string, BuildWatch>;
    /** Pre-loaded extensions of the package's closure, shared with the build worker. */
    readonly extensions?: readonly LoadedExtension[];
}

/** The declarations a package exports. */
export interface Evaluation {
    /** The declarations, one per kind their constructors describe them as. */
    readonly declarations: readonly DeclarationExport[];
    /** The modules the export entries' evaluation loaded. */
    readonly modules: readonly string[];
}

/** An evaluated module's namespace, and the modules its bundle loaded. */
interface EvaluatedModule {
    /** The module's namespace. */
    readonly namespace: unknown;
    /** The modules the bundle loaded, its own among them. */
    readonly modules: readonly string[];
}

/** A constructor kind with its place among the generated entry's functions. */
interface CatalogedKind extends ConstructorKind {
    /** The kind's index among the entry's functions. */
    readonly index: number;
}

/** The declarations a build evaluates in its worker. */
export const Evaluation = {
    /** Evaluate a package's exports, describing each declaration its constructors made. */
    async evaluate(
        projects: readonly Project[],
        catalog: ConstructorCatalog,
        options: EvaluationOptions,
    ): Promise<Evaluation> {
        // list each constructor kind of the package and its dependencies, keyed by package and constructor
        const [first] = projects;
        if (first === undefined) {
            throw BuildError.of("INVARIANT_BROKEN", "an evaluation needs a project");
        }
        const listed: { key: string; kind: CatalogedKind }[] = [];
        const scope = TelemetryScope.of(import.meta.destack.package, first.environment.telemetry);
        await scope.span("destack.evaluate.kinds", {}, async (span) => {
            // read the kinds each directory of the closure declares
            const directories = [
                first.directory,
                ...Object.values(first.tree.directories),
                ...(await installedDirectories(first)),
            ];
            for (const directory of new Set(directories)) {
                const location = await catalog.locate(directory);
                for (const [name, inspected] of await catalog.inspected(location)) {
                    for (const kind of inspected.kinds) {
                        listed.push({
                            key: `${location.name}#${name}`,
                            kind: { ...kind, index: listed.length },
                        });
                    }
                }
            }
            span.setAttribute("destack.evaluate.kinds", listed.length);
        });

        // declare nothing without a kind in the closure, as only a kind's constructor declares
        if (listed.length === 0) {
            return { declarations: [], modules: [] };
        }
        const kinds = Map.groupBy(listed, (entry) => entry.key);

        // evaluate each export entry once, in the first project exporting it
        const declarations: DeclarationExport[] = [];
        const modules = new Set<string>();
        const described = new Set<string>();
        const evaluated = new Set<string>();
        const exported = new Set<string>();
        const unexported = new Map<string, string>();
        for (const project of projects) {
            const entries = Object.entries(project.exports).filter(
                ([, file]) => !evaluated.has(file),
            );
            for (const [, file] of entries) {
                evaluated.add(file);
            }
            if (entries.length === 0) {
                continue;
            }
            const found = await evaluateProject(
                project,
                entries,
                listed.map((entry) => entry.kind),
                kinds,
                options,
            );
            for (const module of found.modules) {
                modules.add(module);
            }
            for (const site of found.exported) {
                exported.add(site);
            }
            for (const [site, name] of found.unexported) {
                unexported.set(site, name);
            }
            for (const declaration of found.declarations) {
                const { symbol, kind, name } = declaration.description;
                const key = JSON.stringify([symbol.symbol.module, symbol.symbol.name, kind, name]);
                if (!described.has(key)) {
                    described.add(key);
                    declarations.push(declaration);
                }
            }
        }

        // refuse a declaration no project exports
        const owner = first.packageJson.package;
        for (const [site, name] of unexported) {
            if (!exported.has(site)) {
                throw BuildError.of(
                    "DECLARATION_INVALID",
                    `declared '${name}' is invalid: missing export in '${owner.name}'`,
                );
            }
        }

        return { declarations, modules: [...modules] };
    },

    /** Evaluate a package's scenarios: names and descriptions, after what each continues. */
    async definitions(
        project: Project,
        read: readonly ScenarioOutline[],
        transformer: ModuleTransformer,
    ): Promise<ScenarioDeclaration[]> {
        // import each scenario, and export its name and its description's JSON
        if (read.length === 0) {
            return [];
        }
        const source = [
            ...read.map(
                (site, index) =>
                    `import { ${JSON.stringify(site.symbol)} as definition${index} } from ${JSON.stringify(join(project.directory, site.source.file))};`,
            ),
            `export const names = [${read.map((_, index) => `definition${index}.name`).join(", ")}];`,
            `export const descriptions = [${read.map((_, index) => describedAt(index)).join(", ")}];`,
        ].join("\n");
        const { names, descriptions } = EvaluatedDefinitions.parse(
            (await evaluateEntry(source, project, { transformer })).namespace,
        );

        // name and describe each as its module does
        const scenarios = read.map((scenario, index) => ({
            ...scenario,
            name: present(names[index], `the name of ${scenario.symbol}`),
            description: present(descriptions[index], `the description of ${scenario.symbol}`),
        }));

        // refuse a name two scenarios share, as a stage finds each by its name
        const named = new Map<string, string>();
        for (const each of scenarios) {
            const location = `${each.source.file}#${each.symbol}`;
            const other = named.get(each.name);
            if (other !== undefined) {
                throw BuildError.of(
                    "DECLARATION_INVALID",
                    `name '${each.name}' of '${location}' is invalid: '${other}' has it too`,
                );
            }
            named.set(each.name, location);
        }

        return scenarios;
    },
};

/** Evaluate one output project's exports, describing each declaration its constructors made. */
async function evaluateProject(
    project: Project,
    entries: readonly (readonly [string, string])[],
    listed: readonly CatalogedKind[],
    kinds: ReadonlyMap<string, readonly { readonly kind: CatalogedKind }[]>,
    options: EvaluationOptions,
): Promise<{
    readonly declarations: DeclarationExport[];
    readonly modules: readonly string[];
    readonly exported: ReadonlySet<string>;
    readonly unexported: ReadonlyMap<string, string>;
}> {
    // evaluate the export entries beside the kinds' functions
    const exports = entries.toSorted(([left], [right]) =>
        left < right ? -1 : Number(left > right),
    );
    const source = generateEntry(
        exports.map(([, file]) => file),
        listed,
    );
    const entered = await evaluateEntry(source, project, options);
    const evaluated = EvaluatedEntry.parse(entered.namespace);
    const scope = TelemetryScope.of(import.meta.destack.package, project.environment.telemetry);

    // find each exported value a constructor made, once, at its first export
    const sites = new Map<unknown, DeclarationSite>(
        evaluated.recorded.map(([value, site]) => [value, DeclarationSite.parse(site)]),
    );
    const seen = new Set<unknown>();
    const inLists: unknown[] = [];
    const found: (readonly [number, DeclarationExport])[] = [];
    const order = new Map(evaluated.recorded.map(([value], index) => [value, index]));
    const owner = project.packageJson.package;
    for (const [index, [, file]] of exports.entries()) {
        const namespace = present(evaluated.entries[index], `the namespace of ${file}`);
        for (const [name, value] of Object.entries(namespace).toSorted(([left], [right]) =>
            left < right ? -1 : Number(left > right),
        )) {
            // leave an exported list, whose elements count as exported once every export declared
            if (Array.isArray(value)) {
                const list: readonly unknown[] = value;
                inLists.push(...list);
                continue;
            }

            // leave a value no constructor made, and one found before
            const site = sites.get(value);
            if (site === undefined || seen.has(value)) {
                continue;
            }
            seen.add(value);

            // describe it as each kind its constructor describes, refusing another package's
            requirePackage(value, owner, name);
            for (const { kind } of constructorKinds(kinds, site)) {
                const located = { owner, name, site, kind };
                const description = await scope.span("destack.evaluate.describe", {}, () =>
                    describeDeclaration(value, located, evaluated, project),
                );
                if (description !== undefined) {
                    found.push([
                        present(order.get(value), `the order of ${name}`),
                        { description, file, export: name },
                    ]);
                }
            }
        }
    }

    // list the declarations in the order their modules made them, which their packages' indexes set
    const declarations = found
        .toSorted(([left], [right]) => left - right)
        .map(([, declaration]) => declaration);

    // take the listed declarations no export of their own declares as exported, unnamed
    for (const element of inLists) {
        seen.add(element);
    }

    // name each module-level declaration its module does not export, by the first kind describing it
    const exported = new Set(
        [...seen].flatMap((value) => {
            const site = sites.get(value);

            return site === undefined ? [] : [siteKey(site)];
        }),
    );
    const unexported = new Map<string, string>();
    for (const [value, site] of sites) {
        if (!seen.has(value) && site.binding === "unexported") {
            let described: DeclarationDescription | undefined;
            for (const { kind } of constructorKinds(kinds, site)) {
                const located = { owner, name: site.constructor, site, kind };
                described ??= await describeDeclaration(value, located, evaluated, project);
            }
            unexported.set(
                siteKey(site),
                present(described, `a description of ${site.package}#${site.constructor}`).name,
            );
        }
    }

    return { declarations, modules: entered.modules, exported, unexported };
}

/** List the kinds of a recorded declaration's constructor, which its package declares. */
function constructorKinds(
    kinds: ReadonlyMap<string, readonly { readonly kind: CatalogedKind }[]>,
    site: DeclarationSite,
): readonly { readonly kind: CatalogedKind }[] {
    return present(
        kinds.get(`${site.package}#${site.constructor}`),
        `the kinds of constructor ${site.package}#${site.constructor}`,
    );
}

/** Key a declaration's site by its module and position. */
function siteKey(site: DeclarationSite): string {
    return `${site.module}:${site.line}:${site.column}`;
}

/** List the installed Destack packages a project depends on, outside its dependencies' builds. */
async function installedDirectories(project: Project): Promise<string[]> {
    // find each runtime dependency without a build in the nearest node_modules above the project
    const { files } = project.environment;
    const directories: string[] = [];
    for (const name of PackageJson.runtimeDependencies(project.packageJson)) {
        if (project.tree.directories[name] !== undefined) {
            continue;
        }
        for (let directory = project.directory; ; directory = dirname(directory)) {
            // take the nearest copy, if it is a Destack package
            const installed = join(directory, "node_modules", name);
            if (await files.exists(installed)) {
                if (await files.exists(join(installed, "destack.json"))) {
                    directories.push(await files.realPath(installed));
                }
                break;
            }
            // stop at the file system's root
            else if (dirname(directory) === directory) {
                break;
            }
        }
    }

    return directories;
}

/** Write the entry importing each export entry, the recorder and every kind's functions. */
function generateEntry(entries: readonly string[], kinds: readonly CatalogedKind[]): string {
    // select each inspecting module once, as the build worker runs it
    const conditions = new Set(["import", "default", ...runtimeConditions(HOST_RUNTIME)]);
    const modules = new Map<string, number>();
    const locate = (inspector: FunctionExport) => locateFunction(inspector, conditions, modules);
    const functions = kinds.map(({ inspector }) => {
        // name each function of the kind, absent ones as undefined
        const describe = locate(inspector.describe);
        const vocabulary = inspector.vocabulary && locate(inspector.vocabulary);
        const symbols = inspector.symbols && locate(inspector.symbols);
        const provides = inspector.provides && locate(inspector.provides);

        // write them as one object
        return `{ describe: ${describe}, vocabulary: ${vocabulary ?? "undefined"}, symbols: ${symbols ?? "undefined"}, provides: ${provides ?? "undefined"} }`;
    });

    // import the recorder first, then the entries and the inspecting modules
    return [
        `import { declared } from ${JSON.stringify(DECLARED_MODULE)};`,
        ...entries.map((file, index) => `import * as entry${index} from ${JSON.stringify(file)};`),
        ...[...modules].map(
            ([specifier, index]) =>
                `import * as inspector${index} from ${JSON.stringify(specifier)};`,
        ),
        // refuse a declared function its module does not export, by its package export and name
        `function required(value, name) { if (typeof value !== "function") throw new TypeError(\`\${name} is not an exported function\`); return value; }`,
        `export const entries = [${entries.map((_, index) => `entry${index}`).join(", ")}];`,
        "export const recorded = declared;",
        `export const functions = [${functions.join(",\n")}];`,
    ].join("\n");
}

/** Name a function in the generated entry, importing its module once. */
function locateFunction(
    inspector: FunctionExport,
    conditions: ReadonlySet<string>,
    modules: Map<string, number>,
): string {
    // require the module the runtime selects
    const path = selectExport(inspector.target, conditions);
    if (typeof path !== "string") {
        throw BuildError.of(
            "INSPECTION_INVALID",
            `package '${inspector.directory}' is invalid: missing '${HOST_RUNTIME}' module at '${inspector.subpath}'`,
        );
    }

    // import each module once by its package specifier
    const specifier = `${inspector.package}${inspector.subpath.slice(1)}`;
    const index = modules.get(specifier) ?? modules.size;
    modules.set(specifier, index);

    // read the function by name, refusing one the module does not export
    const label = `${specifier}#${inspector.name}`;

    return `required(inspector${index}[${JSON.stringify(inspector.name)}], ${JSON.stringify(label)})`;
}

/** Evaluate a generated entry, refusing a failed evaluation as an inspection failure. */
async function evaluateEntry(
    source: string,
    project: Project,
    options: EvaluationOptions,
): Promise<EvaluatedModule> {
    return await bundleAndEvaluate(source, project, options).catch((cause: unknown) => {
        // tell the person why, since the record of a failed build has only its message
        const reason = reasonsOf(cause).join("; ");
        throw BuildError.of(
            "INSPECTION_INVALID",
            `declaration evaluation of '${project.packageJson.package.name}' is invalid: failed with '${reason}'`,
            {
                cause,
            },
        );
    });
}

/** Bundle a generated entry with the modules it imports, then evaluate it as one module. */
async function bundleAndEvaluate(
    source: string,
    project: Project,
    options: EvaluationOptions,
): Promise<EvaluatedModule> {
    // bundle the entry once, or on its warm bundle while the package develops
    const scope = TelemetryScope.of(import.meta.destack.package, project.environment.telemetry);
    const generated = await scope.span("destack.evaluate.bundle", {}, async () =>
        options.watches === undefined
            ? await bundleOnce(
                  await scope.span("destack.evaluate.prepare", {}, () =>
                      entryOptions(source, project, options.transformer, options.extensions),
                  ),
                  project.directory,
              )
            : await bundleWarm(
                  source,
                  project,
                  options.transformer,
                  options.watches,
                  options.extensions,
              ),
    );
    const chunks = generated.filter((file) => file.type === "chunk");
    const [chunk] = chunks;
    if (chunks.length !== 1 || chunk === undefined) {
        throw BuildError.of(
            "INSPECTION_INVALID",
            "declaration evaluation is invalid: requires one JavaScript module",
        );
    }

    // evaluate the entry, linking its externals as the host loads them
    const module = new SourceTextModule(chunk.code);
    await scope.span("destack.evaluate.link", {}, () =>
        module.link(async (specifier) => linkHost(specifier, project.program)),
    );
    await scope.span("destack.evaluate.run", {}, () => module.evaluate());

    return { namespace: module.namespace, modules: chunk.moduleIds };
}

/** Bundle an entry once, closing the bundle either way, failing as a warm bundle fails. */
async function bundleOnce(
    input: InputOptions,
    directory: string,
): Promise<readonly (OutputChunk | OutputAsset)[]> {
    const bundle = await rolldown(input).catch((error: unknown) => {
        throw bundleFailureOf(error, directory);
    });
    try {
        return (await bundle.generate(ENTRY_OUTPUT)).output;
    } catch (error) {
        throw bundleFailureOf(error, directory);
    } finally {
        await bundle.close();
    }
}

/** Bundle an entry on its warm bundle, starting the bundle on the entry's first evaluation. */
async function bundleWarm(
    source: string,
    project: Project,
    transformer: ModuleTransformer,
    watches: Map<string, BuildWatch>,
    extensions?: readonly LoadedExtension[],
): Promise<readonly (OutputChunk | OutputAsset)[]> {
    // start the entry's bundle once
    let watch = watches.get(source);
    if (watch === undefined) {
        const input = await entryOptions(source, project, transformer, extensions);
        watch = await BuildWatch.start(
            input,
            ENTRY_OUTPUT,
            project.directory,
            project.environment,
            undefined,
            undefined,
        );
        watches.set(source, watch);
    }

    return (await watch.latest()).generated;
}

/** Configure the bundle of a generated entry with the modules it imports. */
async function entryOptions(
    source: string,
    project: Project,
    transformer: ModuleTransformer,
    preloaded?: readonly LoadedExtension[],
): Promise<InputOptions> {
    // load the package's extensions, reusing pre-loaded ones from the build worker
    const loaded =
        preloaded ??
        (await loadExtensions(
            project.directory,
            project.packageJson,
            project.tree,
            project.resolver,
            project.engine,
        ));
    const transforms = transformPlugins(
        loaded.map((each) => each.extension),
        {
            directory: project.directory,
            runtime: HOST_RUNTIME,
            server: true,
            // evaluate as a development build, as the host only reads the declarations
            mode: "development",
            dependencies: project.tree.builds,
            resolver: project.resolver,
            environment: project.environment,
        },
    ).map((option) => serverTransform(option));

    return {
        input: ENTRY,
        cwd: project.directory,
        // compile with the engine's options, as a package's tsconfig serves its editor
        tsconfig: project.configuration,
        platform: "node",
        external: isHostModule,
        resolve: { conditionNames: runtimeConditions(HOST_RUNTIME) },
        treeshake: { moduleSideEffects: true },
        plugins: [
            entryPlugin(source),
            assetPlugin(
                project.environment.files,
                new BundleRecorder(project.directory, project.environment.files),
            ),
            treePlugin(project, project.program),
            modulePlugin(transformer),
            ...transforms,
        ],
    };
}

/** List an evaluation's failures: a bundle's located errors, else the telling lines. */
function reasonsOf(cause: unknown): string[] {
    // take each error of a bundle failure, which reads one located error per line
    if (BuildError.is(cause, "BUNDLE_INVALID")) {
        return cause.message.split("\n").filter((line) => line !== "");
    }

    // keep a runtime error's message from its first telling line, as the engine prints a failed call across lines
    const message = cause instanceof Error ? cause.message : String(cause);
    const lines = stripVTControlCharacters(message)
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line !== "");
    const start = Math.max(
        lines.findIndex((line) => !line.endsWith(":")),
        0,
    );
    const kept = lines.slice(start);

    return [kept.length === 0 ? "no message" : kept.join(" ")];
}

/** Link an external of the entry as the host loads it: shared, builtin, build module or file. */
async function linkHost(specifier: string, program: Program): Promise<SyntheticModule> {
    // expose the host module's namespace, the compiler's own instance of a shared one
    const loaded: unknown = program.shares(specifier)
        ? await program.module(specifier)
        : await import(specifier);
    const exports = schema.looseObject({}).parse(loaded);
    const names = Object.keys(exports);

    return new SyntheticModule(names, function () {
        for (const name of names) {
            this.setExport(name, exports[name]);
        }
    });
}

/** Describe one exported declaration as one kind, none where its value function answers none. */
async function describeDeclaration(
    declared: unknown,
    located: {
        readonly owner: PackageVersion;
        readonly name: string;
        readonly site: DeclarationSite;
        readonly kind: CatalogedKind;
    },
    evaluated: EvaluatedEntry,
    project: Project,
): Promise<DeclarationDescription | undefined> {
    // read the kind's value of the declaration and describe it, refusing a failure as the declaration's
    const { owner, name, site, kind } = located;
    const functions = present(
        evaluated.functions[kind.index],
        `the functions of kind ${kind.kind}`,
    );
    let value: unknown;
    let described: unknown;
    try {
        value =
            kind.member === undefined
                ? declared
                : Reflect.get(schema.looseObject({}).parse(declared), kind.member);
        if (value === undefined) {
            return undefined;
        }
        if (typeof functions.describe !== "function") {
            throw BuildError.of(
                "INSPECTION_INVALID",
                `kind ${kind.kind} is invalid: missing describe function`,
            );
        }
        const { role } = project.packageJson.definition;
        described = await Reflect.apply(functions.describe, undefined, [value, role]);
    } catch (cause) {
        const message = Failure.message(cause);
        throw BuildError.of(
            "INSPECTION_INVALID",
            `declaration ${kind.kind} '${name}' in '${site.module}' is invalid: ${message}`,
            { cause },
        );
    }

    // serialize the domain description under the declaration's described name
    const description: unknown = JSON.parse(stringifyDescription(described));
    const parsed = DeclarationDescription.parse({
        name: nameOf(description, name),
        kind: kind.kind,
        package: kind.package,
        symbol: { package: owner, symbol: { module: site.module, name } },
        ...(kind.member === undefined ? {} : { member: kind.member }),
        source: { file: site.module, line: site.line, column: site.column },
        description,
        ...(isProvisioned(value) ? { provisioned: true } : {}),
    });

    // digest each term's definition the kind's code returns for the declaration
    const terms =
        typeof functions.vocabulary === "function"
            ? Terms.parse(Reflect.apply(functions.vocabulary, undefined, [value]))
            : undefined;
    const vocabulary: Record<string, Digest> = {};
    for (const [term, definition] of Object.entries(terms ?? {})) {
        vocabulary[`${parsed.kind}/${term}`] = await Digest.json(
            definition,
            project.environment.crypto,
        );
    }

    // list the symbols the kind's code derives from the declaration
    const symbols =
        typeof functions.symbols === "function"
            ? Symbols.parse(Reflect.apply(functions.symbols, undefined, [value]))
            : undefined;

    // list what the declaration provides to other packages
    const provides =
        typeof functions.provides === "function"
            ? Provided.parse(Reflect.apply(functions.provides, undefined, [value]))
            : undefined;

    return {
        ...parsed,
        ...(terms === undefined ? {} : { vocabulary }),
        ...(symbols === undefined ? {} : { symbols }),
        ...(provides === undefined ? {} : { provides }),
    };
}

/** Read the name a description gives, else the declaration's export name. */
function nameOf(description: unknown, fallback: string): string {
    const name = DescriptionName.safeParse(description);

    return name.success ? name.data.name : fallback;
}

/** Require an exported declaration to record the package that exports it. */
function requirePackage(value: unknown, owner: PackageVersion, name: string): void {
    // read the package stamped on the declaration, and whether it is a package version
    const stamp = PackageVersion.read(value);
    const result = PackageVersion.safeParse(stamp);

    // refuse a declaration without a package
    if (stamp === undefined) {
        throw BuildError.of(
            "INSPECTION_INVALID",
            `declaration '${name}' is invalid: missing package`,
        );
    }
    // refuse a declaration whose package is no package version, such as a bare name
    else if (!result.success) {
        throw BuildError.of(
            "INSPECTION_INVALID",
            `declaration '${name}' is invalid: its package ${JSON.stringify(stamp)} is no package version`,
        );
    }
    // refuse a declaration of another package
    else if (result.data.id !== owner.id || result.data.name !== owner.name) {
        throw BuildError.of(
            "INSPECTION_INVALID",
            `declaration '${name}' is invalid: package '${result.data.name}' declares it, not '${owner.name}'`,
        );
    }
    // refuse a declaration its package stamped at another version than the build evaluates
    else if (result.data.version !== owner.version) {
        throw BuildError.of(
            "INSPECTION_INVALID",
            `declaration '${name}' is invalid: '${owner.name}' stamped it at '${result.data.version}', but the build evaluates '${owner.version}'`,
        );
    }
}

/** Mark dependencies external: Destack ones at builds, shared ones by name, npm ones at files. */
function treePlugin(project: Project, program: Program): Plugin {
    const { tree, runtime, environment } = project;

    return {
        name: "destack-dependency-builds",
        async resolveId(specifier, importer, options) {
            // refuse the package's own import of an internal export, the build's own loads aside
            if (importer?.startsWith(`${project.directory}/`) === true) {
                tree.refuseInternal(specifier);
            }

            // import a Destack dependency's host module from its build, else bundle the output runtime's
            const modules = tree.export(specifier);
            const host = modules?.[HOST_RUNTIME];
            const own = modules?.[runtime];
            if (host !== undefined) {
                return { id: host, external: true };
            } else if (own !== undefined) {
                return { id: own };
            } else if (modules !== undefined) {
                throw BuildError.of(
                    "INSPECTION_INVALID",
                    `specifier '${specifier}' is invalid: missing '${[...new Set([HOST_RUNTIME, runtime])].join(" or ")}' module`,
                );
            }

            // link a module the compiler shares, except the package's own, whose sources the bundle holds
            const name = DependencyName.of(specifier);
            const { packageJson } = project;
            if (program.shares(specifier) && name !== packageJson.package.name) {
                // refuse the package's own import of an npm module unless declared a peer, as the compiler's instance replaces its own
                const isAuthored = importer?.startsWith(`${project.directory}/`) === true;
                const isPeer =
                    project.engine.has(name) ||
                    PackageJson.peers(packageJson).includes(name) ||
                    (packageJson.definition.singletons ?? []).includes(name);
                if (isAuthored && !isPeer) {
                    throw BuildError.of(
                        "DEPENDENCY_INVALID",
                        `dependency '${name}' of '${packageJson.package.name}' is invalid: the compiler shares it, so declare it as a peer`,
                    );
                }

                return { id: specifier, external: true };
            }

            // load an installed or built package's module from its file
            if (specifier.startsWith(".") || specifier.startsWith("\0")) {
                return null;
            }
            // resolve an engine package's module from the package itself, else from the importer
            const isEngine = project.engine.has(DependencyName.of(specifier));
            const from =
                importer === undefined ? undefined : project.resolver.from(specifier, importer);
            const resolved = await this.resolve(specifier, from, { ...options, skipSelf: true });
            const isInstalled =
                resolved !== null && (isEngine || resolved.id.split(sep).includes("node_modules"));

            // link built modules, bundle engine sources
            if (isInstalled && INSTALLED_MODULE.test(resolved.id)) {
                return { id: await environment.files.realPath(resolved.id), external: true };
            } else if (isEngine) {
                return resolved;
            }

            return null;
        },
    };
}

/** Resolve and load the generated entry, setting module URLs and leaving lazy imports. */
function entryPlugin(source: string): Plugin {
    return {
        name: "destack-declarations",
        resolveId(specifier, _importer, options) {
            // resolve the generated entry, the recorder, and a workerd module as one failing once touched
            if (specifier === ENTRY) {
                return ENTRY;
            } else if (specifier === DECLARED_MODULE) {
                return RECORDER;
            } else if (WORKERD_SCHEME.test(specifier)) {
                return `${UNAVAILABLE_PREFIX}${specifier}`;
            }
            // leave lazily imported modules unloaded
            else if (options.kind === "dynamic-import") {
                return { id: specifier, external: true };
            }
            // resolve other modules as usual
            else {
                return null;
            }
        },
        load: (id) => {
            // load the entry, the recorder, a stand-in for a workerd module, and a stylesheet as nothing
            if (id === ENTRY) {
                return source;
            } else if (id === RECORDER) {
                return RECORDER_SOURCE;
            } else if (id.startsWith(UNAVAILABLE_PREFIX)) {
                const code = unavailableModule(id.slice(UNAVAILABLE_PREFIX.length));

                return { code, moduleType: "js" };
            } else if (STYLESHEET.test(id)) {
                return { code: "export {};\n", moduleType: "js" };
            }

            return null;
        },
        transform: {
            filter: { id: /\.[cm]?[jt]sx?$/u, code: /import\.meta\.url/u },
            async handler(code, id) {
                // define the module's URL as its source file's
                const result = await transform(id, code, {
                    define: { "import.meta.url": JSON.stringify(pathToFileURL(id).href) },
                    sourcemap: true,
                });
                if (result.errors.length) {
                    throw BuildError.of("INSPECTION_INVALID", JSON.stringify(result.errors));
                }

                // hand the map on with each unknown source as null, as source map version 3 writes it
                const { map } = result;
                const sources = map?.sources.map((path) => path ?? null);

                return {
                    code: result.code,
                    ...(map === undefined || sources === undefined
                        ? {}
                        : { map: { ...map, sources } }),
                };
            },
        },
    };
}

/** Write the CommonJS module standing in for a runtime module the host lacks, failing once read. */
function unavailableModule(specifier: string): string {
    const message = JSON.stringify(`${specifier} is unavailable while declarations evaluate`);

    return [
        `const fail = () => { throw new Error(${message}); };`,
        'const failing = { get: (_target, key) => (key === "__esModule" ? undefined : fail()), ownKeys: () => [] };',
        "module.exports = new Proxy({}, { ...failing, getPrototypeOf: () => new Proxy({}, failing) });",
        "",
    ].join("\n");
}

/** Transform modules as Vite's server environment does, as the host runs what it evaluates. */
function serverTransform(option: PluginOption): PluginOption {
    // follow nested and pending plugins to each plugin
    if (Array.isArray(option)) {
        return option.map((each: PluginOption) => serverTransform(each));
    } else if (option instanceof Promise) {
        return option.then((each: PluginOption) => serverTransform(each));
    } else if (typeof option !== "object" || option === null || !("transform" in option)) {
        return option;
    }

    // pass each transform the server flag Vite gives server modules
    const { transform: hook } = option;
    if (hook === undefined) {
        return option;
    }
    const handler = typeof hook === "function" ? hook : hook.handler;
    const served: typeof handler = function (code, id, options) {
        return handler.call(this, code, id, {
            ...present(options, "the transform options rolldown passes"),
            ssr: true,
        });
    };

    return {
        ...option,
        transform: typeof hook === "function" ? served : { ...hook, handler: served },
    };
}

/** Report whether a declaration's kind is provisioned, as a resource declaration's kind states. */
function isProvisioned(value: unknown): boolean {
    // read the declaration's kind, then the kind's provisioning
    const kind: unknown =
        typeof value === "object" && value !== null ? Reflect.get(value, "kind") : undefined;
    const provisioned: unknown =
        typeof kind === "object" && kind !== null ? Reflect.get(kind, "provisioned") : undefined;

    return provisioned !== undefined;
}

/** Write the expression reading a definition's description as JSON, by its import's index. */
function describedAt(index: number): string {
    const definition = `definition${index}`;

    return (
        `{ ...(${definition}.layout === undefined ? {} : { layout: ${definition}.layout }), ` +
        `...(${definition}.globals === undefined ? {} : { globals: ${definition}.globals }), ` +
        `parameters: ${definition}.parameters, when: ${definition}.when, then: ${definition}.then }`
    );
}
