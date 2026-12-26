import { schema } from "@destack/schema";
import { PackageVersion } from "./package.ts";
import { PackageError } from "../error/error.ts";

/** The schema of the build metadata supplied to a module through import.meta.destack. */
const moduleMetadataSchema = schema.object({
    /** The package containing this module, including modules bundled from dependencies. */
    package: PackageVersion,
});

/** Immutable module metadata describing its package. */
export type ModuleMetadata = {
    readonly [Key in keyof schema.Infer<typeof moduleMetadataSchema>]: Readonly<
        schema.Infer<typeof moduleMetadataSchema>[Key]
    >;
};

/** Validated module metadata objects, reused by identity across stamped calls in a module. */
const VALIDATED = new WeakMap<object, ModuleMetadata>();

/** Build metadata supplied to a module through import.meta.destack. */
export const ModuleMetadata = Object.assign(moduleMetadataSchema, {
    /** Require the module metadata the module transform passes to a stamped function. */
    require(module: ModuleMetadata | undefined, name: string): ModuleMetadata {
        // require the argument appended by the module transform
        if (!module) {
            throw PackageError.of(
                "DEFINITION_INVALID",
                `call '${name}' is invalid: missing module from the Destack module transform`,
            );
        }

        // reuse a previously validated metadata object
        const existing = VALIDATED.get(module);
        if (existing !== undefined) {
            return existing;
        }
        const parsed = moduleMetadataSchema.parse(module);
        VALIDATED.set(module, parsed);

        return parsed;
    },
});

/** The path of a TypeScript source module, before any query. */
const SOURCE_MODULE = /\.[cm]?tsx?(?:\?.*)?$/u;

/** The prefix of the specifier a module imports its package from, before the package id. */
const PACKAGE_SPECIFIER = "#destack/package/";

/** The prefix of the file a bundle imports a package's module from, before the package id. */
const PACKAGE_FILE = "destack.package.";

/** A release's module of its package, a file beside its package.json that its build leaves out. */
export const PackageModule = {
    /** The module's path in a release. */
    path: "destack.package.js",

    /** Write the specifier a package's modules import it from. */
    specifier(id: string): string {
        return `${PACKAGE_SPECIFIER}${id}`;
    },

    /** Read the package a specifier imports the module of. */
    id(specifier: string): string {
        return specifier.slice(PACKAGE_SPECIFIER.length);
    },

    /** Write the file a bundle imports a package's module from, one per package on any origin. */
    file(id: string): string {
        return `${PACKAGE_FILE}${id}.js`;
    },

    /** Report whether a file name is a package's module file. */
    isFile(name: string): boolean {
        return name.startsWith(PACKAGE_FILE);
    },

    /** The binding a generated module imports its package under. */
    binding: "__destackPackage",

    /** Write the import a generated module takes its package by. */
    import(id: string): string {
        return `import ${PackageModule.binding} from ${JSON.stringify(PackageModule.specifier(id))};`;
    },

    /** Write a value as module code, each copy of a package as the binding its import gives. */
    write(value: unknown, release: PackageVersion): string {
        // mark each copy of the package, then put the binding in place of each mark
        const mark = `\0${PackageModule.binding}`;
        const marked = JSON.stringify(value, (_key, each: unknown) =>
            PackageVersion.safeParse(each).data?.id === release.id ? mark : each,
        );

        return marked.replaceAll(JSON.stringify(mark), PackageModule.binding);
    },

    /** Report whether a specifier names a package's module. */
    isSpecifier(specifier: string): boolean {
        return specifier.startsWith(PACKAGE_SPECIFIER);
    },

    /** Report whether a module is source: outside node_modules, or in TypeScript. */
    isSource(path: string): boolean {
        return !path.split(/[\\/]/u).includes("node_modules") || SOURCE_MODULE.test(path);
    },

    /** Write the module a loader answers the specifier with, the package at its version. */
    source(release: ModuleMetadata["package"]): string {
        return `export default Object.freeze(${JSON.stringify(release)});\n`;
    },
};
