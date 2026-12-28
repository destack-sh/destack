import { isBuiltin } from "node:module";
import type { Runtime } from "../runtime/index.ts";
import { DependencyName } from "../definition/package.ts";
import { DESTACK_MODULE_SCHEME, TOOLCHAIN_PACKAGES } from "../build/runtime.ts";

/** Identify modules a host supplies rather than a package: built-ins and Bun's own. */
export function isHostModule(specifier: string): boolean {
    return isBuiltin(specifier) || specifier === "bun" || specifier.startsWith("bun:");
}

/** Identify host modules the selected Destack runtime supplies, its Destack host's among them. */
export function isRuntimeModule(specifier: string, runtime: Runtime): boolean {
    return (
        specifier.startsWith(DESTACK_MODULE_SCHEME) ||
        (runtime === "bun" && (isHostModule(specifier) || isToolchainModule(specifier)))
    );
}

/** Identify a module of a package the machine's toolchain supplies. */
function isToolchainModule(specifier: string): boolean {
    return TOOLCHAIN_PACKAGES.has(DependencyName.of(specifier));
}
