import { join } from "node:path";
import type { Plugin } from "vite";
import {
    DECLARED_MODULE,
    DECLARED_PASSTHROUGH,
    type ModuleTransformer,
} from "../transform/transform.ts";
import { PackageModule } from "../definition/metadata.ts";
import { present } from "@destack/schema";

/** The resolved id of the declaration recorder, a pass-through outside evaluation. */
const DECLARED_ID = `\0${DECLARED_MODULE}`;

/** The prefix of a package module's resolved id before its directory, free of a URL's `#`. */
const PACKAGE_ID = "\0destack/package:";

/** How a plugin answers a module's package: from its release at load, or from the source here. */
export type PackageResolution = "release" | "source";

/** Inject module metadata while Vite loads package sources, each module stamped once per build. */
export function modulePlugin(
    transformer: ModuleTransformer,
    resolution: PackageResolution = "source",
): Plugin {
    // generated modules belong to the package Vite serves at its root
    let root: string | undefined;

    return {
        name: "destack-module",
        enforce: "pre",
        configResolved(configuration) {
            root = configuration.root;
        },
        async resolveId(specifier, importer) {
            // provide the declaration recorder as its pass-through
            if (specifier === DECLARED_MODULE) {
                return DECLARED_ID;
            }
            // leave a source module's package to its release in a build's output
            else if (
                PackageModule.isSpecifier(specifier) &&
                importer !== undefined &&
                !PackageModule.isBuilt(importer) &&
                resolution === "release"
            ) {
                return { id: specifier, external: true };
            }
            // answer a source module's package here, by the package's directory, a generated one's by the root's
            else if (
                PackageModule.isSpecifier(specifier) &&
                importer !== undefined &&
                !PackageModule.isBuilt(importer)
            ) {
                const isGenerated = importer.startsWith("\0");
                const path = isGenerated
                    ? join(present(root, "Vite's root"), "package.json")
                    : importer;
                const owner = await transformer.packages.find(path);
                if (owner === undefined) {
                    throw new TypeError(`module '${importer}' is in no package`);
                } else if (PackageModule.specifier(owner.metadata.package.id) !== specifier) {
                    throw new TypeError(
                        `module '${importer}' imports '${specifier}', not its package's`,
                    );
                }

                return `${PACKAGE_ID}${owner.directory}`;
            }

            return null;
        },
        async load(id) {
            // provide the declaration recorder, and each importer's package
            if (id === DECLARED_ID) {
                return DECLARED_PASSTHROUGH;
            } else if (id.startsWith(PACKAGE_ID)) {
                const directory = id.slice(PACKAGE_ID.length);
                const owner = await transformer.packages.find(join(directory, "package.json"));
                if (owner === undefined) {
                    throw new TypeError(`directory '${directory}' is no package`);
                }

                return PackageModule.source(owner.metadata.package);
            }

            return null;
        },
        transform: {
            filter: { id: /\.[cm]?tsx?(?:\?|$)/u },
            async handler(code, id) {
                // leave virtual modules unchanged, and stamp the others once per text
                const query = id.indexOf("?");
                const path = query === -1 ? id : id.slice(0, query);
                if (id.startsWith("\0")) {
                    return;
                }

                // keep earlier maps, since stamps move no line
                const stamped = await transformer.transform(code, path);

                return stamped === undefined ? undefined : { code: stamped, map: null };
            },
        },
    };
}
