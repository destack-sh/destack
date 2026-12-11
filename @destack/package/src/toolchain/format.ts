import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { PackageError } from "../error/index.ts";
import type { Toolchain } from "./toolchain.ts";

/** This package's directory, from which workspace tools resolve through the root node_modules. */
const PACKAGE_DIRECTORY = fileURLToPath(new URL("../..", import.meta.url));

/** Fixed source formatting shared by editors and managed commands. */
export const formatConfiguration = {
    tabWidth: 4,
    printWidth: 100,
    useTabs: false,
    semi: true,
    singleQuote: false,
    trailingComma: "all",
    endOfLine: "lf",
    proseWrap: "preserve",
    sortImports: false,
    sortPackageJson: false,
} as const;

/** The shape of the formatter's module loaded from a toolchain. */
interface FormatterModule {
    /** Format source text with fixed settings. */
    readonly format: (
        filename: string,
        source: string,
        options: typeof formatConfiguration,
    ) => Promise<{ readonly code: string; readonly errors: readonly unknown[] }>;
}

/** Format generated source with a toolchain's formatter and the package files' fixed settings. */
export async function formatSource(
    filename: string,
    source: string,
    toolchain: Toolchain,
    from: string = PACKAGE_DIRECTORY,
): Promise<string> {
    // load the formatter's module from the toolchain, refusing one without its format function
    const directory = toolchain.locate(["@destack/check", "oxfmt"], from);
    const entry = createRequire(join(directory, "package.json")).resolve("oxfmt");
    const loaded: unknown = await import(pathToFileURL(entry).href);
    if (!isFormatter(loaded)) {
        throw PackageError.of("TOOL_BROKEN", `the formatter has no format function: '${entry}'`);
    }

    // format with the fixed settings and reject parse failures
    const result = await loaded.format(filename, source, formatConfiguration);
    if (result.errors.length) {
        throw PackageError.of("TOOL_BROKEN", JSON.stringify(result.errors));
    }

    return result.code;
}

/** Check whether an imported module exports the formatter's format function. */
function isFormatter(value: unknown): value is FormatterModule {
    return (
        typeof value === "object" &&
        value !== null &&
        "format" in value &&
        typeof value.format === "function"
    );
}
