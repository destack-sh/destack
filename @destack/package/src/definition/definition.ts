import { schema } from "@destack/schema";
import { Language } from "./language.ts";
import { Runtime, SERVER_RUNTIMES } from "../runtime/index.ts";
import { TemplateDefinition } from "../template/index.ts";
import { DependencyName, PackageId, PackageName } from "./package.ts";
import {
    DeclarationConstructorMap,
    DeclarationKindDefinition,
    FunctionReference,
    StampMap,
} from "./constructor.ts";
import { Sandbox } from "./sandbox.ts";
import { PackagePath } from "../file/file.ts";
import { PackageError } from "../error/index.ts";

/** The export of a package's test layer, serving its dependents' tests outside any build. */
export const TEST_EXPORT = "./test";

/** The subpaths an app exports: its interface, its implementation and its test kit. */
const APP_SUBPATHS = new Set([
    "package",
    "object",
    "declare",
    "client",
    "stack",
    "setting",
    "view",
    "error",
    "server",
    "test",
    "inspect",
    "provider",
    "destack.json",
]);

/** A finding the package accepts in some files with a reason, failing once nothing matches. */
export const Expectation = schema.object({
    /** The files the findings are in, relative to the package. */
    files: schema.array(schema.string().min(1)).min(1),
    /** The rules whose findings are accepted, such as `eslint/no-console`. */
    rules: schema.array(schema.string().regex(/^[a-z][a-z0-9-]*\/[a-z][a-z0-9-]*$/u)).min(1),
    /** Why the findings are right here. */
    reason: schema.string().min(1),
});
/** A finding the package accepts in named files, with its reason. */
export type Expectation = schema.Infer<typeof Expectation>;

/** How checking treats the files of a package or workspace. */
const CheckSettings = schema.object({
    /** The accepted findings, each with its reason. */
    expect: schema.array(Expectation).min(1),
});

/** The JSON Schema address of the release that wrote a definition. */
const SchemaAddress = schema
    .string()
    .regex(/^https:\/\/destack\.app\/schemas\/(?:[^/]+\/)?destack\.json$/u);

/** The settings a workspace root shares with its members. */
const WorkspaceSettings = schema.object({
    /** How checking treats the workspace's files: accepted findings, by root-relative paths. */
    check: CheckSettings.exactOptional(),
});

/** The databases a package's tests run against: SQLite, PostgreSQL. */
export const TestDatabase = schema.enum(["sqlite", "postgresql"]);
/** A database a package's tests run against. */
export type TestDatabase = schema.Infer<typeof TestDatabase>;

/** The databases some of a package's test files run against instead of the package's. */
const TestOverride = schema.object({
    /** The test files, relative to the package. */
    files: schema.array(schema.string()).min(1),
    /** The databases the files run against. */
    databases: schema.array(TestDatabase).min(1),
});

/** How a package's tests run beyond the conventions: the databases, SQLite alone by default. */
export const TestSettings = schema.object({
    /** The databases every test runs against, for a package storing in each. */
    databases: schema.array(TestDatabase).min(1),
    /** The databases some files run against instead, such as a test of one storage backend. */
    overrides: schema.array(TestOverride).exactOptional(),
});
/** How a package's tests run beyond the conventions. */
export type TestSettings = schema.Infer<typeof TestSettings>;

/** The roles a package takes: runtime, bundled, an app or a bridge, or a host of the engine. */
export const PACKAGE_ROLES = ["builtin", "library", "app", "bridge", "host"] as const;

/** What a package is: part of the runtime, bundled by its importers, installed, or a host. */
export const PackageRole = Object.assign(schema.enum(PACKAGE_ROLES), {
    /** Report whether a role makes a package part of the engine, which its apps import. */
    isEngine(role: (typeof PACKAGE_ROLES)[number]): boolean {
        return role === "builtin" || role === "library";
    },

    /** Report whether a space installs a role's packages: apps, and bridges to other services. */
    isInstallable(role: (typeof PACKAGE_ROLES)[number]): boolean {
        return role === "app" || role === "bridge";
    },
});
/** What a package is: part of the runtime, bundled by its importers, installed, or a host. */
export type PackageRole = schema.Infer<typeof PackageRole>;

/** The declarations authored in destack.json. */
const definition = schema.object({
    /** The JSON Schema address of the release that wrote the definition. */
    $schema: SchemaAddress,
    /** The immutable identity assigned when creating this package. */
    id: PackageId,
    /** What the package is: a builtin, a library, an app, a bridge or a host. */
    role: PackageRole,
    /** The language used by the package. */
    language: Language,
    /** Source generation settings for a registry template package. */
    template: TemplateDefinition.exactOptional(),
    /** The runtimes the package's exports compile for. */
    runtimes: schema.array(Runtime).min(1).exactOptional(),
    /** The modules a host starts beside the bin, such as Worker scripts. */
    entrypoints: schema.array(PackagePath).min(1).exactOptional(),
    /** The packages shared as one instance with the code the package loads, beyond the builtins. */
    singletons: schema.array(DependencyName).min(1).exactOptional(),
    /** What the package's workloads and views always use beyond the bare sandbox. */
    sandbox: Sandbox.exactOptional(),
    /** The declaration constructors the build describes, by name. */
    declarations: DeclarationConstructorMap.exactOptional(),
    /** The kinds the package defines for its dependents' constructors, such as `resource`. */
    kinds: schema.array(DeclarationKindDefinition).exactOptional(),
    /** The functions, tags and constructors receiving the calling module, by export path. */
    stamps: StampMap.exactOptional(),
    /** The sources a code generator writes, as `sideEffects` globs, built without source maps. */
    generated: schema.array(schema.string().min(1)).min(1).exactOptional(),
    /** The extension building dependent packages, such as `./build#viewExtension`. */
    build: FunctionReference.exactOptional(),
    /** The packages whose build extensions compile this package beyond its runtime dependencies. */
    extensions: schema.array(PackageName).min(1).exactOptional(),
    /** How checking treats the package: the findings it accepts. */
    check: CheckSettings.exactOptional(),
    /** How the package's tests run beyond the conventions. */
    test: TestSettings.exactOptional(),
    /** The settings of the workspace this package's directory roots. */
    workspace: WorkspaceSettings.exactOptional(),
    /** Settings of the exports keyed by the names in package.json exports. */
    exports: schema
        .record(
            schema.string(),
            schema.object({
                /** The runtimes this export compiles for, replacing the package's. */
                runtimes: schema.array(Runtime).min(1).exactOptional(),
                /** Whether only builtins import the export, as Go's internal packages. */
                internal: schema.boolean().exactOptional(),
            }),
        )
        .exactOptional(),
});

/** The declarations authored in destack.json. */
export const PackageDefinition = Object.assign(definition, {
    /** Parse the text of a destack.json at a path, refusing an invalid one by its path. */
    read(text: string, path: string): PackageDefinition {
        // refuse runtimes for a test kit, which tests load from source and no build compiles
        const value = parseDefinition(definition, text, path);
        const kit = Object.keys(value.exports ?? {}).find((name) =>
            PackageDefinition.isTestKit(name),
        );
        if (kit !== undefined) {
            throw PackageError.of(
                "DEFINITION_INVALID",
                `export '${kit}' is invalid: test kit without a runtime`,
            );
        }

        return requireRuntimes(value);
    },

    /** Report whether an export is a test kit: a path through a test directory. */
    isTestKit(name: string): boolean {
        return subpathOf(name).split("/").includes("test");
    },
    /** Refuse the exports a package's role forbids. */
    requireExports(value: PackageDefinition, name: string, entries: readonly string[]): void {
        // refuse an app or a bridge without its package
        const isInstallable = PackageRole.isInstallable(value.role);
        const isPackaged = entries.some((entry) => subpathOf(entry) === "package");
        if (isInstallable && !isPackaged) {
            throw PackageError.of(
                "EXPORT_INVALID",
                `${value.role} '${name}' is invalid: missing ./package export`,
            );
        }
        // refuse a library's package
        else if (value.role === "library" && isPackaged) {
            throw PackageError.of(
                "EXPORT_INVALID",
                `library '${name}' is invalid: exports ./package`,
            );
        }

        // refuse such a package's subpath outside the standard ones and its providers
        const free = entries.find((entry) => {
            const subpath = subpathOf(entry);

            return !APP_SUBPATHS.has(subpath) && !subpath.startsWith("provider/");
        });
        if (isInstallable && free !== undefined) {
            throw PackageError.of(
                "EXPORT_INVALID",
                `${value.role} '${name}' is invalid: exports '${free}', outside the standard subpaths`,
            );
        }

        // refuse a comparison its export leaves off a server runtime, as machines compare on theirs
        const servers = (value.runtimes ?? []).filter((runtime) =>
            SERVER_RUNTIMES.some((server) => server === runtime),
        );
        for (const { kind, compare } of PackageDefinition.comparisons(value)) {
            const [subpath = ""] = compare.split("#");
            const compiled = PackageDefinition.runtimes(value, subpath);
            const missing = servers.find((runtime) => !compiled.includes(runtime));
            if (missing !== undefined) {
                throw PackageError.of(
                    "EXPORT_INVALID",
                    `package '${name}' is invalid: '${subpath}' compares ${kind} declarations without '${missing}', where machines compare releases`,
                );
            }
        }
    },

    /** List the comparisons a package defines: its declaration constructors' and its kinds'. */
    comparisons(
        value: PackageDefinition,
    ): readonly { readonly kind: string; readonly compare: FunctionReference }[] {
        // read every kind a constructor describes or the package defines, with a comparison
        const described = Object.values(value.declarations ?? {}).flatMap(
            (constructor) => constructor.describes,
        );

        return [...described, ...(value.kinds ?? [])].flatMap((each) =>
            "compare" in each && each.compare !== undefined
                ? [{ kind: each.kind, compare: each.compare }]
                : [],
        );
    },
    /** Refuse importing an export of another package where the layout forbids it. */
    requireImport(
        importer: { readonly name: string; readonly role: PackageRole; readonly isTest: boolean },
        imported: { readonly name: string; readonly role: PackageRole },
        entry: string,
    ): void {
        // allow a package and tests every import
        if (importer.name === imported.name || importer.isTest) {
            return;
        }

        // read the subpath: an implementation is private to its app or bridge, a test kit to tests
        const subpath = subpathOf(entry);
        const specifier = subpath === "" ? imported.name : `${imported.name}/${subpath}`;
        const isPrivate = subpath === "server" || subpath.startsWith("provider/");
        const isTestKit = PackageDefinition.isTestKit(entry);

        // refuse the implementation of an app or a bridge
        const isInstallable = PackageRole.isInstallable(imported.role);
        if (isInstallable && isPrivate) {
            throw PackageError.of(
                "DEPENDENCY_INVALID",
                `'${importer.name}' is invalid: imports '${specifier}', private to its package`,
            );
        }
        // refuse a test kit outside tests
        else if (isTestKit) {
            throw PackageError.of(
                "DEPENDENCY_INVALID",
                `'${importer.name}' is invalid: imports '${specifier}' outside its tests`,
            );
        }
        // refuse either in a builtin, as the runtime never loads userland
        else if (importer.role === "builtin" && isInstallable) {
            throw PackageError.of(
                "DEPENDENCY_INVALID",
                `builtin '${importer.name}' is invalid: imports ${imported.role} '${specifier}'`,
            );
        }
    },
    /** Report whether the definition declares an export's runtimes. */
    isDeclared(value: PackageDefinition, name: string): boolean {
        return (
            value.exports?.[name] !== undefined ||
            value.runtimes !== undefined ||
            PackageDefinition.isTestKit(name)
        );
    },

    /** List the runtimes an export compiles for: its own, the package's, or none for a test kit. */
    runtimes(value: PackageDefinition, name: string): Runtime[] {
        // compile no test kit, which tests load from source
        if (PackageDefinition.isTestKit(name)) {
            return [];
        }

        // compile for the export's own runtimes, else the package's
        const runtimes = value.exports?.[name]?.runtimes ?? value.runtimes;
        if (runtimes === undefined) {
            throw PackageError.of(
                "DEFINITION_INVALID",
                `export '${name}' is invalid: missing runtimes`,
            );
        }

        return runtimes;
    },
});

/** The validated contents of destack.json. */
export type PackageDefinition = schema.Infer<typeof definition>;

/** The destack.json of a workspace root that is not a package. */
const workspaceDefinition = schema.object({
    /** The JSON Schema address of the release that wrote the definition. */
    $schema: SchemaAddress,
    /** The settings the workspace shares with its members. */
    workspace: WorkspaceSettings,
});

/** The contents of a destack.json: a package's definition, or a workspace root's. */
const anyDefinition = schema.union([definition, workspaceDefinition]);

/** The contents of a destack.json: a package's definition, or a workspace root's. */
export const Definition = Object.assign(anyDefinition, {
    /** Parse a destack.json at a path, refusing an invalid one by its path. */
    read(text: string, path: string): Definition {
        const value = parseDefinition(anyDefinition, text, path);

        return "id" in value ? requireRuntimes(value) : value;
    },
    /** Read the package a definition defines, nothing for a workspace root without a package. */
    package(value: Definition): PackageDefinition | undefined {
        return "id" in value ? value : undefined;
    },
});

/** The contents of a destack.json. */
export type Definition = schema.Infer<typeof anyDefinition>;

/** Read an export entry's subpath without its leading `./`, empty for the root. */
function subpathOf(entry: string): string {
    return entry.replace(/^\.\/?/u, "");
}

/** Refuse the process ability of a package compiling for no Bun runtime. */
function requireRuntimes(value: PackageDefinition): PackageDefinition {
    // run workloads in a Bun process only from a package compiling for Bun
    const runtimes = [
        ...(value.runtimes ?? []),
        ...Object.values(value.exports ?? {}).flatMap((entry) => entry.runtimes ?? []),
    ];
    if (value.sandbox?.process !== undefined && !runtimes.includes("bun")) {
        throw PackageError.of(
            "DEFINITION_INVALID",
            "process ability is invalid: requires the bun runtime",
        );
    }

    return value;
}

/** Parse the text of a destack.json at a path, refusing invalid JSON or values by the path. */
function parseDefinition<Shape extends schema.Schema>(
    shape: Shape,
    text: string,
    path: string,
): schema.Output<Shape> {
    // read the JSON, refusing text that is none
    let value: unknown;
    try {
        value = JSON.parse(text);
    } catch (error) {
        throw PackageError.of("DEFINITION_INVALID", `definition '${path}' is invalid: not JSON`, {
            cause: error,
        });
    }

    // read the definition, refusing it with each issue's path and message
    const parsed = shape.safeParse(value);
    if (!parsed.success) {
        const issues = parsed.error.issues.map(
            (issue: schema.Issue) => `${issue.path.join(".")}: ${issue.message}`,
        );
        const detail = issues.join("; ");
        throw PackageError.of("DEFINITION_INVALID", `definition '${path}' is invalid: ${detail}`, {
            cause: parsed.error,
        });
    }

    return parsed.data;
}
