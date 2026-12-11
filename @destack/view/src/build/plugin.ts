import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { present } from "@destack/schema";
import solid from "@solidjs/vite-plugin";
import { parseSync, Visitor } from "rolldown/utils";
import type { BundleMode, Plugin, PluginOption } from "@destack/package/build";
import { ViewError } from "../error/error.ts";

/** The package declaring views, whose installation resolves the framework's generated imports. */
export const VIEW_PACKAGE = "@destack/view";

/** The module the compiled JSX of every module imports, bundled dependencies' included. */
const RUNTIME_MODULE = `${VIEW_PACKAGE}/runtime`;

/** The modules of Solid's packages. */
const SOLID = /^(?:solid-js|@solidjs\/)/u;

/** Return the Solid and framework plugins for a runtime and bundle mode, in tests too. */
export function viewPlugins(ssr: boolean, mode: BundleMode): PluginOption[] {
    return [
        frameworkPlugin(),
        // compile hydratable markup on both runtimes, as any package's components may render in a server-rendered island
        solid({
            ssr,
            serverFunctions: false,
            // leave out the traces for Chrome's timeline, which take longer than most updates they time
            performanceTracks: false,
            // name components, bindings and signals with their source lines in development, which Solid's diagnostics read
            solid: {
                moduleName: RUNTIME_MODULE,
                hydratable: true,
                sourceNames: mode === "development",
            },
        }),
    ];
}

/** Refuse Solid server functions and resolve the framework's and the runtime's imports. */
function frameworkPlugin(): Plugin {
    // start resolutions at this installation, or at the project's package.json once configured
    const importer = fileURLToPath(import.meta.url);
    let isDevelopment = false;
    let project: string | undefined;

    return {
        name: `${VIEW_PACKAGE}/framework`,
        enforce: "pre",
        options(options) {
            // take the project from the bundler's working directory, which Vite's root replaces below
            if (options.cwd !== undefined) {
                project = join(options.cwd, "package.json");
            }
        },
        config: {
            order: "post",
            handler(configuration) {
                // include Solid's modules from this installation, as a project may not depend on them
                const optimized = (configuration.optimizeDeps ??= {});
                optimized.include = (optimized.include ?? []).map((name) =>
                    SOLID.test(name) ? `${VIEW_PACKAGE} > ${name}` : name,
                );
            },
        },
        configResolved(configuration) {
            isDevelopment = configuration.command === "serve";
            project = join(configuration.root, "package.json");
        },
        transform: {
            filter: { id: /\.[cm]?[jt]sx?(?:\?|$)/u, code: /["']use server["']/u },
            handler(code, id) {
                // reject server-function directives before framework compilation
                const [path = id] = id.split("?");
                const parsed = parseSync(path, code);
                if (parsed.errors.length) {
                    throw ViewError.of(
                        "SOURCE_INVALID",
                        `framework source '${id}' is invalid: does not parse`,
                    );
                }
                new Visitor({
                    ExpressionStatement(node) {
                        if (node.directive === "use server") {
                            throw ViewError.of(
                                "SERVER_FUNCTION_INVALID",
                                `source '${id}' at offset ${node.start} is invalid: solid server functions are unsupported`,
                            );
                        }
                    },
                }).visit(parsed.program);
            },
        },
        resolveId: {
            filter: { id: /^(?:solid-js|@solidjs\/web|@destack\/view\/runtime)(?:\/|$)/u },
            async handler(source, origin) {
                // tell runtime imports from generated framework imports
                const isRuntime =
                    source === RUNTIME_MODULE || source.startsWith(`${RUNTIME_MODULE}/`);
                const isGenerated =
                    origin?.replace(/^\0/u, "").startsWith("virtual:solid-") === true;

                // resolve the runtime as the project's dependency, whichever module imports it
                if (isRuntime) {
                    return await this.resolve(
                        source,
                        present(project, "the project's package.json"),
                        {
                            skipSelf: true,
                        },
                    );
                }
                // resolve generated imports and development refresh modules from this installation
                else if (isDevelopment || isGenerated) {
                    return await this.resolve(source, importer, { skipSelf: true });
                }
                // leave every other framework import to the project's resolution
                else {
                    return null;
                }
            },
        },
    };
}
