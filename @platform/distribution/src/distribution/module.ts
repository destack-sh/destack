import type { FileSystem } from "@destack/environment";
import { dirname, extname } from "node:path";
import { applyAfterTransforms } from "@destack/package/bun";
import { Resolver } from "@destack/package/resolver";
import { Version } from "@destack/schema";
import {
    DECLARED_MODULE,
    DECLARED_PASSTHROUGH,
    ModuleTransformer,
} from "@destack/package/transform";
import { type ModuleMetadata, PackageModule } from "@destack/package";
import "@destack/view/bun/preload";

/** The namespace the declaration recorder loads from, apart from the files. */
const DECLARED_NAMESPACE = "destack-declared";

/** The namespace a package's module loads from, by the importing module's path. */
const PACKAGE_NAMESPACE = "destack-package";

/** The Bun loader of each source extension, TypeScript for every other. */
const LOADERS: Readonly<Record<string, Bun.Loader>> = { ".tsx": "tsx", ".jsx": "jsx" };

/** Stamp package metadata into each source within Bun's single source load. */
export function modulePlugin(files: FileSystem, version?: string): Bun.BunPlugin {
    // share package lookup results across modules in this compilation
    const transformer = new ModuleTransformer({
        resolver: new Resolver(files, { source: import.meta.destack.package.version }),
    });

    // stamp the distribution version into the metadata of each package no release gave one
    const stamp = (metadata: ModuleMetadata): ModuleMetadata =>
        version !== undefined && !Version.isRelease(metadata.package.version)
            ? { ...metadata, package: { ...metadata.package, version } }
            : metadata;

    return {
        name: "destack-executable-module",
        setup(build) {
            // provide the declaration recorder as its pass-through
            build.onResolve({ filter: /^virtual:destack-declared$/u }, () => ({
                path: DECLARED_MODULE,
                namespace: DECLARED_NAMESPACE,
            }));
            build.onLoad({ filter: /.*/u, namespace: DECLARED_NAMESPACE }, () => ({
                contents: DECLARED_PASSTHROUGH,
                loader: "js",
            }));

            // answer a source module's package, leaving a built dependency's to its release
            build.onResolve({ filter: /^#destack\/package\//u }, ({ importer }) =>
                PackageModule.isSource(importer)
                    ? { path: importer, namespace: PACKAGE_NAMESPACE }
                    : undefined,
            );
            build.onLoad({ filter: /.*/u, namespace: PACKAGE_NAMESPACE }, async ({ path }) => {
                // read the importer's package, refusing a module outside every package
                const owner = await transformer.package(path);
                if (owner === undefined) {
                    throw new TypeError(`module '${path}' is in no package`);
                }

                return {
                    contents: PackageModule.source(stamp(owner.metadata).package),
                    loader: "js",
                };
            });

            // stamp each source file of a package
            build.onLoad({ filter: /\.[cm]?[jt]sx?$/u }, async ({ path }) => {
                // leave files outside Destack packages to the bundler
                const owner = await transformer.package(path);
                if (owner === undefined) {
                    return;
                }

                // stamp the distribution version into the package's metadata and run after-transforms
                const metadata = stamp(owner.metadata);
                const source = await files.readTextFile(path);
                const stamped =
                    (await transformer.stamp(source, path, { ...owner, metadata })) ?? source;
                const applied = await applyAfterTransforms(
                    stamped,
                    path,
                    LOADERS[extname(path)] ?? "ts",
                );

                return {
                    contents: applied.contents,
                    loader: applied.loader,
                    resolveDir: dirname(path),
                };
            });
        },
    };
}
