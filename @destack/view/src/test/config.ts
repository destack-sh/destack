import * as test from "@destack/test/config";
import { loadTransforms } from "@destack/build/local";
import type { Environment } from "@destack/environment";
import type { Resolver } from "@destack/package/resolver";
import { builtinModules } from "node:module";
import { fileURLToPath } from "node:url";

/** The Solid libraries views use, whose JSX the view's transforms compile, never Bun. */
const SOLID_LIBRARIES = /\/node_modules\/(?:solid-js|@solidjs\/[^/]+)\//u;

/** Non-test, non-UI TypeScript modules loaded natively by Bun when driving Chromium. */
const NATIVE_TYPESCRIPT =
    /^(?!.*\/@destack\/(?:test|view|ui|style|theme)\/src\/)(?!.*\/src\/view\/)(?!.*\.stylex\.ts$).*(?<!\.test|\.scenario)\.ts$/u;

/** How a test configuration compiles components beside its DOM. */
export interface ViewTestOptions {
    /** Compile components to hydrate pages a server rendered. */
    readonly isHydrated?: boolean;
    /** Play scenarios in Chromium. */
    readonly isBrowser?: boolean;
    /** The resolver finding the engine's packages. */
    readonly resolver: Resolver;
}

/** Define a test configuration that compiles modules as builds do and renders them into a DOM. */
export function defineConfiguration(
    configuration: Extract<test.TestConfiguration, { readonly tier: test.TestTier }>,
    environment: Environment<"files" | "process">,
    options: ViewTestOptions,
): ReturnType<typeof test.defineConfiguration> {
    // transform modules as builds do, for the server outside the DOM and to hydrate when asked
    const root = configuration.root ?? environment.process.workingDirectory;
    const isBrowser = options.isBrowser === true;
    const isDom = configuration.test?.environment === undefined && !isBrowser;
    // play browser scenarios in the space a run names, else in a memory space on the package's scenario page
    const isSpace = environment.process.variables[test.SPACE_VARIABLE] !== undefined;
    const drivers = fileURLToPath(new URL(isBrowser ? "page.ts" : "index.ts", import.meta.url));
    const setup = fileURLToPath(new URL(isSpace ? "space.ts" : "memory.ts", import.meta.url));
    const transforms = loadTransforms(
        {
            directory: root,
            runtime: isDom ? "browser" : "bun",
            server: !isDom || options.isHydrated === true,
            environment,
        },
        options.resolver,
    );

    // render components in a DOM, loading the runtime's modules natively for test servers
    return test.defineConfiguration(
        {
            ...configuration,
            plugins: [
                {
                    name: "destack-runtime-modules",
                    enforce: "pre",
                    resolveId: (id) =>
                        /^(?:node|bun):/u.test(id) || builtinModules.includes(id)
                            ? { id, external: true }
                            : undefined,
                },
                transforms,
                ...(isDom || isBrowser ? [test.scenarioPlugin([drivers])] : []),
                ...(configuration.plugins ?? []),
            ],
            test: {
                environment: isBrowser
                    ? "node"
                    : fileURLToPath(new URL("environment.ts", import.meta.url)),
                // compile Solid libraries through view's transforms; load plain core .ts natively when driving Chromium
                server: {
                    deps: {
                        inline: [SOLID_LIBRARIES],
                        ...(isBrowser ? { external: [NATIVE_TYPESCRIPT] } : {}),
                    },
                },
                // fail a test outside the browser on a warning or error it logs, and give each DOM test its own window
                ...(isBrowser
                    ? {}
                    : {
                          setupFiles: [
                              fileURLToPath(new URL("console.ts", import.meta.url)),
                              ...(isDom
                                  ? [fileURLToPath(new URL("window.ts", import.meta.url))]
                                  : []),
                          ],
                      }),
                ...configuration.test,
                ...(isBrowser
                    ? {
                          globalSetup: [configuration.test?.globalSetup ?? [], setup].flat(),
                          // run one browser scenario file at a time so WASM workers do not starve on small runners
                          fileParallelism: false,
                          maxConcurrency: 4,
                          // run after the parallel projects
                          sequence: { groupOrder: 1 },
                      }
                    : {}),
            },
        },
        environment,
        options.resolver,
    );
}
