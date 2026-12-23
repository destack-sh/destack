import { dirname, join, relative, resolve, isAbsolute, sep } from "node:path";
import type { Program } from "@destack/package/bun";
import type { Environment, FileSystem } from "@destack/environment";
import { runtimeConditions, TYPESCRIPT_CONFIGURATION } from "@destack/package/build";
import { PackageError } from "@destack/package/error";
import {
    DependencyName,
    PackageDefinition,
    PackageJson,
    type PackageExport,
    TEST_EXPORT,
} from "@destack/package";
import { type JsonObject, type JsonValue, present, schema, type Version } from "@destack/schema";
import { PackagePath } from "@destack/package/file";
import { type Runtime } from "@destack/package/runtime";
import { Resolver } from "@destack/package/resolver";
import { BuildEngine } from "../build/engine.ts";
import { BuildTree } from "../dependency/tree.ts";
import { type ESTree, parseSync, Visitor } from "rolldown/utils";

/** The directories of a package that hold its modules and tests. */
const MODULE_DIRECTORIES = ["src", "test", "tests"];

/** A test module's path within its package: a test file, or a module of a test directory. */
const TEST_MODULE = /(?:^|[\\/])tests?[\\/]|\.test\.[cm]?[jt]sx?$/u;

/** A handler module's path within its package: an object's code beside it, named after it. */
const HANDLER_MODULE = /^src[\\/](.+\.handler)\.ts$/u;

/** The module extensions a package's own sources use. */
const SOURCE_EXTENSION = /\.(?:[cm]?ts|tsx)$/u;

/** The extensions of declaration files, which describe modules other files implement. */
const DECLARATION_EXTENSION = /\.d\.[cm]?ts$/u;

/** Source manifests and selected runtime exports for a package build. */
export interface Project {
    /** The absolute package directory. */
    directory: string;
    /** The package.json and destack.json, at the versions the build releases. */
    packageJson: PackageJson;
    /** The versions the build releases its source packages at, by package name. */
    versions: Readonly<Record<string, Version>>;
    /** Source files keyed by public export name. */
    exports: Record<string, string>;
    /** Source declarations keyed by public export name. */
    types: Record<string, string>;
    /** Source modules of the commands the package installs, by command name, on Bun alone. */
    bins: Record<string, string>;
    /** The runtime used for conditional dependency resolution and compilation. */
    runtime: Runtime;
    /** The package's root modules: exports, type declarations and extra modules. */
    entries: readonly string[];
    /** The builds of the package's Destack dependencies, materialized for it. */
    tree: BuildTree;
    /** The resolver finding the tree's builds, else installs. */
    resolver: Resolver;
    /** The directories of the engine's packages by name, which a package on the engine imports. */
    engine: ReadonlyMap<string, string>;
    /** The engine's shared compiler configuration, which the build compiles modules with. */
    configuration: string;
    /** The files the build reads and the processes its transforms run. */
    environment: Environment<"files" | "process">;
    /** The compiling program, which shares its toolchain with the code the build loads. */
    program: Program;
}

/** The source a compiler reads: its directory, runtime and versions. */
export interface SourceOptions {
    /** The source package directory. */
    directory: string;
    /** The runtime the source is read for. */
    runtime: Runtime;
    /** The versions the build releases its source packages at, by package name. */
    versions?: Readonly<Record<string, Version>>;
    /** The workspace members among the dependencies, free to import internal exports. */
    members?: readonly string[];
}

/** A package's inputs opened for evaluation, indexing and compilation. */
export const Project = {
    /** Open package inputs and prepare one compiler configuration. */
    async open(
        options: SourceOptions & {
            /** Public modules selected for this output. */
            entries?: Readonly<Record<string, string>>;
            /** The versions the build releases its source packages at, by package name. */
            versions?: Readonly<Record<string, Version>>;
            /** The materialized dependency builds, by package name, or a read tree. */
            tree: Readonly<Record<string, string>> | BuildTree;
            /** The engine the build runs on. */
            engine: BuildEngine;
            /** Whether the entries render pages at build, on any runtime. */
            isPrerender?: boolean;
            /** Canonical directory and manifest shared across outputs of one build. */
            manifest?: { readonly directory: string; readonly packageJson: PackageJson };
        },
        environment: Environment<"files" | "process">,
        program: Program,
    ): Promise<Project> {
        // read the package.json and destack.json and select the runtime's exports
        const { files } = environment;
        const engine = BuildEngine.resolver(options.engine, files, options.versions ?? {});
        const definition = await readPackageSource(
            options.directory,
            options.runtime,
            options.entries,
            options.isPrerender ?? false,
            engine,
            options.manifest,
        );

        // read the dependencies' builds and list the root modules
        const tree =
            options.tree instanceof BuildTree
                ? options.tree
                : await BuildTree.read(options.tree, files, options.members ?? []);
        const roots = [
            ...Object.values(definition.exports),
            ...Object.values(definition.types),
            ...Object.values(definition.bins),
        ];
        const entries = [...new Set(roots.filter((path) => /\.[cm]?[jt]sx?$/u.test(path)))];

        // find the tree's builds over the engine, and take the engine's compiler configuration every tsconfig.json extends
        const resolver = BuildEngine.resolver(
            options.engine,
            files,
            options.versions,
            tree.directories,
        );
        const typescript = options.engine.packages[TYPESCRIPT_CONFIGURATION.package];
        const configuration = join(
            present(
                typescript,
                `the engine's '${TYPESCRIPT_CONFIGURATION.package}' for '${options.directory}'`,
            ),
            TYPESCRIPT_CONFIGURATION.file,
        );

        return {
            ...definition,
            entries,
            tree,
            resolver,
            engine: engine.packages,
            configuration,
            environment,
            program,
        };
    },

    /** Read a package's canonical directory and manifest with its engine imports. */
    async read(
        directory: string,
        resolver: Resolver,
    ): Promise<{ readonly directory: string; readonly packageJson: PackageJson }> {
        // read package.json and merge the engine packages the shipped modules import
        const { files } = resolver;
        const canonical = await files.realPath(directory);
        const read = await readPackageJson(canonical, resolver);
        const imported = await Project.imports(canonical, read, resolver.packages, files);
        const packageJson = { ...read, dependencies: { ...read.dependencies, ...imported } };

        return { directory: canonical, packageJson };
    },

    /** List a package's own modules, leaving out declarations, dependencies and nested packages. */
    async files(directory: string, files: FileSystem): Promise<string[]> {
        // walk its module directories, entering no dependency, nested package or link
        const listed: string[] = [];
        const pending = MODULE_DIRECTORIES.map((name) => join(directory, name));
        for (let path = pending.pop(); path !== undefined; path = pending.pop()) {
            const isNested = path !== directory && (await files.exists(join(path, "package.json")));
            if (!(await files.exists(path)) || isNested) {
                continue;
            }
            for (const entry of await files.readDirectory(path)) {
                const child = join(path, entry.name);
                if (entry.kind === "directory" && entry.name !== "node_modules") {
                    pending.push(child);
                } else if (entry.kind === "file" && isModule(child)) {
                    listed.push(child);
                }
            }
        }

        return listed.toSorted();
    },

    /** List the engine packages a package's modules import, each at its engine's range. */
    async imports(
        directory: string,
        packageJson: PackageJson,
        engine: ReadonlyMap<string, string>,
        files: FileSystem,
    ): Promise<Record<string, string>> {
        // take none for a package off the engine
        const range = packageJson.engines["destack"];
        if (range === undefined) {
            return {};
        }

        // read each shipped module's bare specifiers, keeping the engine's packages
        const imported: Record<string, string> = {};
        const modules = await Project.files(directory, files);
        for (const path of modules.filter((each) => !Project.isTest(relative(directory, each)))) {
            for (const specifier of moduleImports(path, await files.readTextFile(path))) {
                const name = DependencyName.of(specifier);
                if (engine.has(name)) {
                    imported[name] = range;
                }
            }
        }

        return imported;
    },

    /** Report whether a module of a package, by its path within it, belongs to its tests. */
    isTest(path: string): boolean {
        return TEST_MODULE.test(path);
    },

    /** Report whether a file declares types for a module another file implements. */
    isDeclaration(file: string): boolean {
        return DECLARATION_EXTENSION.test(file);
    },
};

/** Report whether a file is a module of the package's own sources, not a declaration. */
function isModule(file: string): boolean {
    return SOURCE_EXTENSION.test(file) && !DECLARATION_EXTENSION.test(file);
}

/** Read a package at the versions a build releases, selecting its exports for one runtime. */
async function readPackageSource(
    directory: string,
    runtime: Runtime,
    entries: Readonly<Record<string, string>> | undefined,
    isPrerender: boolean,
    resolver: Resolver,
    manifest?: { readonly directory: string; readonly packageJson: PackageJson },
): Promise<
    Omit<
        Project,
        "entries" | "configuration" | "tree" | "resolver" | "engine" | "environment" | "program"
    >
> {
    // read the package.json and destack.json, reusing a manifest when shared across outputs
    const { files } = resolver;
    const read = manifest ?? (await Project.read(directory, resolver));
    directory = read.directory;
    const { packageJson } = read;
    const definition = packageJson.definition;

    // refuse the exports its role forbids
    const authored = packageJson.exports === undefined ? [] : Object.keys(mapExports(packageJson));
    PackageDefinition.requireExports(definition, packageJson.package.name, authored);

    // select package exports using the runtime's standard conditions
    const conditions = new Set(["import", "default", ...runtimeConditions(runtime)]);
    const typeConditions = new Set(["types", ...conditions]);
    const authoredEntries = entries
        ? Object.fromEntries(
              Object.entries(entries).map(([name, path]) => [name, `./${PackagePath.parse(path)}`]),
          )
        : await expandPatterns(directory, mapExports(packageJson), files);
    const exports: Record<string, string> = {};
    const types: Record<string, string> = {};
    for (const [name, entry] of Object.entries(authoredEntries)) {
        // compile concrete exports the runtime supports
        if (
            !isCompiled(name, definition, isPrerender ? undefined : runtime, entries !== undefined)
        ) {
            continue;
        }

        // select the export's type packageJson and runtime module
        const type = selectType(entry, typeConditions);
        if (type !== undefined) {
            types[name] = resolve(directory, type);
        }
        const module = selectModule(entry, conditions);
        if (module !== undefined) {
            exports[name] = resolve(directory, module);
        }
    }

    // compile the code of the package's object types, which each store of them runs
    if (entries === undefined) {
        for (const file of await Project.files(directory, files)) {
            const name = HANDLER_MODULE.exec(relative(directory, file))?.[1];
            if (name !== undefined) {
                exports[`./${name}`] = file;
            }
        }
    }

    // require at least one runtime or type export unless the caller explicitly passed entries
    if (entries === undefined && !Object.keys(exports).length && !Object.keys(types).length) {
        throw PackageError.of("TARGET_INVALID", `runtime '${runtime}' is invalid: missing exports`);
    }

    // compile the commands the package installs into its whole Bun output
    const isBinOutput = runtime === "bun" && entries === undefined;
    const bins = Object.fromEntries(
        Object.entries(isBinOutput ? packageJson.bin : {}).map(([command, path]) => [
            command,
            resolve(directory, PackagePath.parse(path.replace(/^\.\//u, ""))),
        ]),
    );

    return {
        directory,
        packageJson,
        versions: resolver.versions,
        exports,
        types,
        bins,
        runtime,
    };
}

/** Decide whether an output compiles an export, refusing invalid names and missing entries. */
function isCompiled(
    name: string,
    definition: PackageDefinition,
    runtime: Runtime | undefined,
    isSelected: boolean,
): boolean {
    // require a subpath export of a concrete module
    if (!isSelected && name !== "." && !name.startsWith("./")) {
        throw PackageError.of(
            "DEFINITION_INVALID",
            `export '${name}' is invalid: must be a valid export name`,
        );
    }

    // skip the test layer
    if (name === TEST_EXPORT && !isSelected) {
        return false;
    }

    // skip exports of other runtimes, refusing a selected entry of another runtime, any runtime rendering pages at build
    const isSupported =
        runtime === undefined || PackageDefinition.runtimes(definition, name).includes(runtime);
    if (!isSupported && isSelected) {
        throw PackageError.of(
            "TARGET_INVALID",
            `entry '${name}' is invalid: its runtime '${runtime}' is not supported`,
        );
    }

    return isSupported;
}

/** Select an export's type declaration module by package path, absent without a script one. */
function selectType(entry: PackageExport, conditions: ReadonlySet<string>): string | undefined {
    // select a script declaration with a relative path
    const type = selectExport(entry, conditions);
    if (type === undefined || type === null || !/\.[cm]?[jt]sx?$/u.test(type)) {
        return undefined;
    }
    if (!type.startsWith("./")) {
        throw PackageError.of(
            "DEFINITION_INVALID",
            `type export path ${type} is invalid: must be a relative path`,
        );
    }

    return PackagePath.parse(type.slice(2));
}

/** Select an export's runtime module by path, absent for no target or a declaration file. */
function selectModule(entry: PackageExport, conditions: ReadonlySet<string>): string | undefined {
    // select a relative target, leaving declaration files to the types
    const path = selectExport(entry, conditions);
    if (path === undefined || path === null) {
        return undefined;
    }
    if (!path.startsWith("./") || isAbsolute(path)) {
        throw PackageError.of(
            "DEFINITION_INVALID",
            `export path '${path}' is invalid: must be a relative path`,
        );
    }

    return /\.d\.[cm]?ts$/u.test(path) ? undefined : PackagePath.parse(path.slice(2));
}

/** Read a package's package.json and destack.json, at the version a build releases it at. */
export async function readPackageJson(directory: string, resolver: Resolver): Promise<PackageJson> {
    // read package.json and destack.json
    const { files } = resolver;
    const metadata = schema
        .jsonObject()
        .parse(JSON.parse(await files.readTextFile(resolve(directory, "package.json"))));
    const path = resolve(directory, "destack.json");
    const configuration = PackageDefinition.read(await files.readTextFile(path), path);

    // read the version the package resolves at
    const scope = present(await resolver.package(directory), `the package at '${directory}'`);
    const packageJson = PackageJson.parse({
        package: {
            id: configuration.id,
            name: metadata["name"],
            version: scope.version,
        },
        definition: configuration,
        ...(metadata["exports"] === undefined ? {} : { exports: metadata["exports"] }),
        bin: field(metadata, "bin"),
        dependencies: field(metadata, "dependencies"),
        engines: field(metadata, "engines"),
        peerDependencies: field(metadata, "peerDependencies"),
        peerDependenciesMeta: field(metadata, "peerDependenciesMeta"),
        optionalDependencies: field(metadata, "optionalDependencies"),
        devDependencies: field(metadata, "devDependencies"),
        ...(metadata["sideEffects"] === undefined ? {} : { sideEffects: metadata["sideEffects"] }),
        ...(metadata["publishConfig"] === undefined
            ? {}
            : { publishConfig: metadata["publishConfig"] }),
    });
    // refuse a package on the engine read without one, or listing one of its packages, and a stray singleton
    PackageJson.requireEngine(packageJson, resolver.packages);
    PackageJson.requireSingletons(packageJson);
    const definition = packageJson.definition;

    // require each export's settings to refer to an export of package.json
    const overridden = Object.keys(definition.exports ?? {});
    const exported = overridden.length === 0 ? {} : mapExports(packageJson);
    const stale = overridden.find((name) => !Object.hasOwn(exported, name));
    if (stale !== undefined) {
        throw PackageError.of(
            "DEFINITION_INVALID",
            `export settings '${stale}' are invalid: destack.json sets an export missing from package.json`,
        );
    }

    // require a TypeScript package
    if (definition.language !== "typescript") {
        throw PackageError.of(
            "LANGUAGE_INVALID",
            "TypeScript++ package is invalid: building it requires the language toolchain",
        );
    }

    // associate peer metadata with authored dependency requirements
    for (const name of Object.keys(packageJson.peerDependenciesMeta)) {
        if (!Object.hasOwn(packageJson.peerDependencies, name)) {
            throw PackageError.of(
                "DEPENDENCY_INVALID",
                `peer dependency '${name}' is invalid: undeclared`,
            );
        }
    }

    return packageJson;
}

/** Read a package.json field, an empty object when absent. */
function field(metadata: JsonObject, name: string): JsonValue {
    return metadata[name] ?? {};
}

/** Expand each pattern export into the concrete modules its target matches, as Node resolves. */
async function expandPatterns(
    directory: string,
    exports: Readonly<Record<string, PackageExport>>,
    files: FileSystem,
): Promise<Record<string, PackageExport>> {
    const expanded: Record<string, PackageExport> = {};
    for (const [name, entry] of Object.entries(exports)) {
        // take a concrete export
        if (!name.includes("*")) {
            expanded[name] = entry;
        }
        // refuse a pattern without one pattern target
        else if (typeof entry !== "string" || !entry.includes("*")) {
            throw PackageError.of(
                "DEFINITION_INVALID",
                `pattern export '${name}' is invalid: must map to one pattern target`,
            );
        }
        // key each file the target matches by the text its wildcard stands for
        else {
            const [prefix = "", suffix = ""] = PackagePath.parse(entry.slice(2)).split("*");
            const listed = await files.readDirectory(join(directory, dirname(prefix)), {
                recursive: true,
            });
            for (const { name: file } of listed) {
                const path = join(dirname(prefix), file).replaceAll(sep, "/");
                const isMatch = path.length >= prefix.length + suffix.length;
                if (isMatch && path.startsWith(prefix) && path.endsWith(suffix)) {
                    const stem = path.slice(prefix.length, path.length - suffix.length);
                    expanded[name.replace("*", stem)] = `./${path}`;
                }
            }
        }
    }

    return expanded;
}

/** List the declaration files a package exports, which no runtime compiles. */
export function exportedDeclarations(packageJson: PackageJson): string[] {
    const conditions = new Set(["types", "import", "default"]);

    return Object.entries(mapExports(packageJson)).flatMap(([name, entry]) => {
        const type = name.includes("*") ? undefined : selectType(entry, conditions);

        return type !== undefined && /\.d\.[cm]?ts$/u.test(type) ? [type] : [];
    });
}

/** Key a package's exports by export name, such as `.` and `./server`. */
export function mapExports(packageJson: PackageJson): Readonly<Record<string, PackageExport>> {
    // require exports
    const authored = packageJson.exports;
    if (authored === undefined) {
        throw PackageError.of(
            "DEFINITION_INVALID",
            "package build is invalid: requires package.json exports",
        );
    }

    // key a conditions map by its subpaths, and a single target as the root export
    if (
        typeof authored === "object" &&
        authored !== null &&
        !Array.isArray(authored) &&
        Object.keys(authored).some((name) => name.startsWith("."))
    ) {
        return authored;
    }

    return { ".": authored };
}

/** Select a package export using declaration-order conditional resolution. */
export function selectExport(
    value: PackageExport | undefined,
    conditions: ReadonlySet<string>,
): string | null | undefined {
    // return a target as it is
    if (typeof value === "string" || value === null) {
        return value;
    }
    // refuse an absent definition
    else if (value === undefined) {
        throw PackageError.of(
            "DEFINITION_INVALID",
            "package export definition is invalid: must match its schema",
        );
    }

    // try a fallback list's alternatives, or the matching conditions in declaration order
    const candidates = Array.isArray(value)
        ? value
        : Object.entries(value).flatMap(([condition, entry]) =>
              conditions.has(condition) ? [entry] : [],
          );
    for (const candidate of candidates) {
        const selected = selectExport(candidate, conditions);
        if (selected !== undefined) {
            return selected;
        }
    }

    return undefined;
}

/** Parse the bare specifiers a module imports or re-exports, statically or dynamically. */
function moduleImports(path: string, code: string): string[] {
    // read the module's declarations, leaving one that does not parse to the compile to report
    const parsed = parseSync(path, code);
    if (parsed.errors.length > 0) {
        return [];
    }

    // take each declaration's and literal dynamic import's source
    const specifiers: string[] = [];
    const take = (source: ESTree.Expression | ESTree.StringLiteral | null | undefined) => {
        const isText = source?.type === "Literal" && typeof source.value === "string";
        if (isText && DependencyName.isBare(source.value)) {
            specifiers.push(source.value);
        }
    };
    new Visitor({
        ImportDeclaration: (node) => take(node.source),
        ExportNamedDeclaration: (node) => take(node.source),
        ExportAllDeclaration: (node) => take(node.source),
        ImportExpression: (node) => take(node.source),
    }).visit(parsed.program);

    return specifiers;
}
