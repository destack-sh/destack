import { type Component, lazy } from "solid-js";
import { ViewError } from "../error/error.ts";

/** A component whose module loads at the first draw. */
export type LazyComponent<Properties extends object = Record<string, never>> =
    Component<Properties> & {
        /** Load the module ahead of the first draw. */
        readonly preload: () => Promise<unknown>;
    };

/** Load a view's module lazily, failing as MODULE_UNREACHABLE. */
export function lazyModule<Properties extends object>(
    load: () => Promise<{ readonly default: Component<Properties> }>,
): LazyComponent<Properties> {
    return lazy(async () => await loadModule(load));
}

/** Load a view's module, failing as MODULE_UNREACHABLE. */
export async function loadModule<Module>(load: () => Promise<Module>): Promise<Module> {
    return await load().catch((cause: unknown) => {
        throw ViewError.of("MODULE_UNREACHABLE", "could not load view module", { cause });
    });
}
