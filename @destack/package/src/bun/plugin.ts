/// <reference types="bun" />
import {
    DECLARED_MODULE,
    DECLARED_PASSTHROUGH,
    type ModuleTransformer,
} from "../transform/transform.ts";
import { PackageModule } from "../definition/metadata.ts";

/** The namespace a package's module loads from, by the importing module's path. */
const PACKAGE_NAMESPACE = "destack-package";

/** Optional extra module transform hooks registered by preloads. */
export const AFTER_TRANSFORM_SYMBOL = Symbol.for("destack.bun.afterTransform");

/** Type of the optional extra transform hook invoked after metadata stamping. */
export type AfterTransform = (
    code: string,
    path: string,
) => Promise<{ readonly contents: string; readonly loader?: Bun.Loader } | undefined>;

/** Register an extra module transform hook to run after metadata stamping. */
export function registerAfterTransform(transform: AfterTransform): void {
    const existing: unknown = Reflect.get(globalThis, AFTER_TRANSFORM_SYMBOL);
    if (Array.isArray(existing)) {
        existing.push(transform);
    } else {
        Reflect.set(globalThis, AFTER_TRANSFORM_SYMBOL, [transform]);
    }
}

/** Apply all registered after-transform hooks in order to a stamped module. */
export async function applyAfterTransforms(
    code: string,
    path: string,
    loader: Bun.Loader,
): Promise<{
    readonly contents: string;
    readonly loader: Bun.Loader;
    readonly isChanged: boolean;
}> {
    // run each registered after-transform hook sequentially
    let current = code;
    let currentLoader = loader;
    let isChanged = false;
    const after: unknown = Reflect.get(globalThis, AFTER_TRANSFORM_SYMBOL);
    if (Array.isArray(after)) {
        for (let index = 0; index < after.length; index += 1) {
            const hook: unknown = after[index];
            if (typeof hook !== "function") {
                throw new TypeError("registered after-transform hook is not a function");
            }
            const transformed: unknown = await Reflect.apply(hook, undefined, [current, path]);
            if (typeof transformed === "object" && transformed !== null) {
                const contents: unknown = Reflect.get(transformed, "contents");
                const nextLoader: unknown = Reflect.get(transformed, "loader");
                if (typeof contents === "string") {
                    current = contents;
                    if (nextLoader === "ts" || nextLoader === "tsx" || nextLoader === "js") {
                        currentLoader = nextLoader;
                    }
                    isChanged = true;
                }
            }
        }
    }

    return { contents: current, loader: currentLoader, isChanged };
}

/** Inject Destack module metadata while Bun loads package sources, stamped once per text. */
export function modulePlugin(transformer: ModuleTransformer): Bun.BunPlugin {
    return {
        name: "destack-module",
        setup(build) {
            // provide the declaration recorder as its pass-through
            build.module(DECLARED_MODULE, () => ({ contents: DECLARED_PASSTHROUGH, loader: "js" }));

            // answer a source module's package, leaving a built dependency's to its release
            build.onResolve({ filter: /^#destack\/package\//u }, ({ importer }) =>
                PackageModule.isSource(importer)
                    ? { path: importer, namespace: PACKAGE_NAMESPACE }
                    : undefined,
            );
            build.onLoad({ filter: /.*/u, namespace: PACKAGE_NAMESPACE }, async ({ path }) => {
                const owner = await transformer.package(path);
                if (owner === undefined) {
                    throw new TypeError(`module '${path}' is in no package`);
                }

                return { contents: PackageModule.source(owner.metadata.package), loader: "js" };
            });

            // stamp package sources, since runtime loads need contents and bundles take the rest
            const isBundling = build.config !== undefined;
            build.onLoad({ filter: /\.[cm]?tsx?$/u }, async ({ path }) => {
                // stamp the module's source, passing unchanged sources on to later bundler plugins
                const code = await transformer.resolver.files.readTextFile(path);
                const result = await transformer.transform(code, path);
                const stamped = result ?? code;
                // run registered after-transform hooks in order when not bundling
                const loader: Bun.Loader = /\.[cm]?tsx$/u.test(path) ? "tsx" : "ts";
                if (!isBundling) {
                    const applied = await applyAfterTransforms(stamped, path, loader);
                    if (applied.isChanged) {
                        return { contents: applied.contents, loader: applied.loader };
                    }
                }
                if (result === undefined && isBundling) {
                    return undefined;
                }

                return { contents: stamped, loader };
            });
        },
    };
}
