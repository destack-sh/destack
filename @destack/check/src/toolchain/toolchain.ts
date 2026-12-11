import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Toolchain } from "@destack/package/toolchain";

export { Toolchain };

/** Read the directory of `@destack/check`, whose dependencies are the checking tools. */
export function checkPackageDirectory(): string {
    return fileURLToPath(new URL("../..", import.meta.url));
}

/** Find the module with this package's lint rules: the toolchain's bundle, or the source. */
export function lintModule(toolchain: Toolchain): string {
    return toolchain.directory === undefined
        ? fileURLToPath(new URL("../lint/index.ts", import.meta.url))
        : join(toolchain.directory, "lint.js");
}
