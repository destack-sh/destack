import { dirname, join, resolve, isAbsolute, sep } from "node:path";
import type { Program } from "@destack/package/bun";
import { type Environment, type FileSystem, FileSystemError } from "@destack/environment";
import { runtimeConditions } from "@destack/package/build";
import { ReleasedPackage } from "./dependency.ts";
import { PackageError } from "@destack/package/error";
import { PackageDefinition, PackageJson, type PackageExport, TEST_EXPORT } from "@destack/package";
import { type JsonObject, type JsonValue, schema, type Version } from "@destack/schema";
import { PackagePath } from "@destack/package/file";
import { type Runtime } from "@destack/package/runtime";
import { PackageLocator } from "@destack/package/locator";
import { BuildTree } from "../dependency/tree.ts";

/** The directories of a package that hold its modules and tests. */
const MODULE_DIRECTORIES = ["src", "test", "tests"];

/** The module extensions a package's own sources use. */
const SOURCE_EXTENSION = /\.(?:[cm]?ts|tsx)$/u;

/** The extensions of declaration files, which describe modules other files implement. */
const DECLARATION_EXTENSION = /\.d\.[cm]?ts$/u;

/** Source manifests and selected runtime exports for a package build. */
export interface Project {
    /** The authored compiler configuration's real path, absent without one. */
    configuration: string | undefined;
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
    /** The files the build reads and the processes its transforms run. */
    environment: Environment<"files" | "process">;
    /** The compiling program, which shares its toolchain with the code the build loads. */
    program: Program;
}

/** The source a compiler reads: its directory, runtime, configuration and versions. */
export interface SourceOptions {
    /** The source package directory. */
    directory: string;
    /** The runtime the source is read for. */
    runtime: Runtime;
    /** The TypeScript configuration, absent for the package defaults. */
    configuration?: string;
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
            /** The materialized directory of each Destack dependency's build, by package name. */
            tree: Readonly<Record<string, string>>;
            /** Whether the entries render pages at build, on any runtime. */
            isPrerender?: boolean;
        },
        environment: Environment<"files" | "process">,
        program: Program,
    ): Promise<Project> {
        // read the package.json and destack.json and select the runtime's exports
        const { files } = environment;
        const definition = await readPackageSource(
            options.directory,
            options.runtime,
            options.entries,
            options.versions ?? {},
            files,
            options.isPrerender ?? false,
        );
        const authored = resolve(definition.directory, options.configuration ?? "tsconfig.json");

        // use an explicit configuration or the package's existing configuration
        let hasConfiguration = true;
        try {
            await files.stat(authored);
        } catch (error) {
            if (
                options.configuration !== undefined ||
                !FileSystemError.is(error, "FILE_NOT_FOUND")
            ) {
                throw error;
            }
            hasConfiguration = false;
        }

        // read the dependencies' builds and list the root modules
        const tree = await BuildTree.read(options.tree, files, options.members ?? []);
        const roots = [
            ...Object.values(definition.exports),
            ...Object.values(definition.types),
            ...Object.values(definition.bins),
        ];
        const entries = [...new Set(roots.filter((path) => /\.[cm]?[jt]sx?$/u.test(path)))];

        return {
            ...definition,
            configuration: hasConfiguration ? await files.realPath(authored) : undefined,
            entries,
            tree,
            environment,
            program,
        };
    },

    /** List a package's own modules, leaving out declarations, dependencies and nested packages. */
    async files(directory: string, environment: Environment<"files">): Promise<string[]> {
        // walk its module directories, entering no dependency, nested package or link
        const { files } = environment;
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
    versions: Readonly<Record<string, Version>>,
    files: FileSystem,
    isPrerender: boolean,
): Promise<Omit<Project, "configuration" | "entries" | "tree" | "environment" | "program">> {
    // read the package.json and destack.json
    directory = await files.realPath(directory);
    const packageJson = await readPackageJson(directory, files, versions);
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

    // require at least one runtime or type export
    if (!Object.keys(exports).length && !Object.keys(types).length) {
        throw PackageError.of(
            "TARGET_INVALID",
            `runtime '${runtime}' is invalid: it has no exports`,
        );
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
        versions,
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
            `export '${name}' is invalid: it must be a valid export name`,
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
            `type export path ${type} is invalid: it must be a relative path`,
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
            `export path '${path}' is invalid: it must be a relative path`,
        );
    }

    return /\.d\.[cm]?ts$/u.test(path) ? undefined : PackagePath.parse(path.slice(2));
}

/** Read a package's package.json and destack.json, at the version a build releases it at. */
export async function readPackageJson(
    directory: string,
    files: FileSystem,
    versions: Readonly<Record<string, Version>> = {},
): Promise<PackageJson> {
    // read package.json and destack.json
    const metadata = schema
        .jsonObject()
        .parse(JSON.parse(await files.readTextFile(resolve(directory, "package.json"))));
    const path = resolve(directory, "destack.json");
    const configuration = PackageDefinition.read(await files.readTextFile(path), path);
    const packageJson = PackageJson.parse({
        package: {
            id: configuration.id,
            name: metadata["name"],
            version: PackageLocator.release(
                directory,
                ReleasedPackage.parse(metadata),
                versions,
                import.meta.destack.package.version,
            ),
        },
        definition: configuration,
        ...(metadata["exports"] === undefined ? {} : { exports: metadata["exports"] }),
        bin: field(metadata, "bin"),
        dependencies: field(metadata, "dependencies"),
        peerDependencies: field(metadata, "peerDependencies"),
        peerDependenciesMeta: field(metadata, "peerDependenciesMeta"),
        optionalDependencies: field(metadata, "optionalDependencies"),
        devDependencies: field(metadata, "devDependencies"),
        ...(metadata["sideEffects"] === undefined ? {} : { sideEffects: metadata["sideEffects"] }),
        ...(metadata["publishConfig"] === undefined
            ? {}
            : { publishConfig: metadata["publishConfig"] }),
    });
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
                `peer dependency '${name}' is invalid: it is undeclared`,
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
                `pattern export '${name}' is invalid: it must map to one pattern target`,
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
            "package build is invalid: it requires package.json exports",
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
            "package export definition is invalid: it must match its schema",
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
