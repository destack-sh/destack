/// <reference types="bun" />
import {
    DECLARED_MODULE,
    DECLARED_PASSTHROUGH,
    type ModuleTransformer,
} from "../transform/transform.ts";
import { PackageModule } from "../definition/metadata.ts";

/** The namespace a package's module loads from, by the importing module's path. */
const PACKAGE_NAMESPACE = "destack-package";

/** Inject Destack module metadata while Bun loads package sources, stamped once per text. */
export function modulePlugin(transformer: ModuleTransformer): Bun.BunPlugin {
    return {
        name: "destack-module",
        setup(build) {
            // provide the declaration recorder as its pass-through
            build.module(DECLARED_MODULE, () => ({ contents: DECLARED_PASSTHROUGH, loader: "js" }));

            // answer a source module's package, leaving a built dependency's to its release
            build.onResolve({ filter: /^#destack\/package\//u }, ({ importer }) =>
                PackageModule.isBuilt(importer)
                    ? undefined
                    : { path: importer, namespace: PACKAGE_NAMESPACE },
            );
            build.onLoad({ filter: /.*/u, namespace: PACKAGE_NAMESPACE }, async ({ path }) => {
                const owner = await transformer.packages.find(path);
                if (owner === undefined) {
                    throw new TypeError(`module '${path}' is in no package`);
                }

                return { contents: PackageModule.source(owner.metadata.package), loader: "js" };
            });

            // stamp package sources, since runtime loads need contents and bundles take the rest
            const isBundling = build.config !== undefined;
            build.onLoad({ filter: /\.[cm]?tsx?$/u }, async ({ path }) => {
                // stamp the module's source, passing unchanged sources on to later bundler plugins
                const code = await transformer.environment.files.readTextFile(path);
                const result = await transformer.transform(code, path);
                if (result === undefined && isBundling) {
                    return undefined;
                }
                const loader = /\.[cm]?tsx$/u.test(path) ? "tsx" : "ts";

                return { contents: result ?? code, loader };
            });
        },
    };
}
