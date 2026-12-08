import { isBuiltin } from "node:module";
import type { CSSOptions } from "vite";
import { nth, Version } from "@destack/schema";
import { type Runtime, WORKERD_SCHEME } from "../runtime/index.ts";
import { DependencyName } from "../definition/package.ts";

/** Lightning CSS's `light-dark()` flag, `Features.LightDark` in its `node/flags.js`. */
export const LIGHT_DARK_FEATURE = 1_048_576;

/** The scheme of the modules a Destack host supplies to the code it runs. */
export const DESTACK_MODULE_SCHEME = "destack:";

/** Workerd's Node modules then, per developers.cloudflare.com/workers/runtime-apis/nodejs. */
const WORKERD_NODE_MODULES: ReadonlySet<string> = new Set([
    "_stream_wrap",
    "assert",
    "async_hooks",
    "buffer",
    "child_process",
    "cluster",
    "console",
    "crypto",
    "dgram",
    "diagnostics_channel",
    "dns",
    "domain",
    "events",
    "fs",
    "http",
    "http2",
    "https",
    "inspector",
    "module",
    "net",
    "os",
    "path",
    "perf_hooks",
    "process",
    "punycode",
    "querystring",
    "readline",
    "repl",
    "sqlite",
    "stream",
    "string_decoder",
    "test",
    "timers",
    "tls",
    "trace_events",
    "tty",
    "url",
    "util",
    "v8",
    "vm",
    "wasi",
    "worker_threads",
    "zlib",
]);

/** The browsers Destack builds for: Baseline widely available on 2026-10-27, engines of 2024-04. */
export const BROWSER_TARGETS: readonly string[] = [
    "chrome124",
    "edge124",
    "firefox125",
    "safari17.4",
];

/** Select the syntax a runtime compiles to: the baseline browsers', or current syntax elsewhere. */
export function runtimeTarget(runtime: Runtime): string[] {
    return runtime === "browser" ? [...BROWSER_TARGETS] : ["esnext"];
}

/** Select how a runtime's stylesheets compile. */
export function runtimeCss(runtime: Runtime): CSSOptions {
    // keep light-dark() native, as the theme switches appearance at runtime where lowering cannot follow
    return runtime === "browser"
        ? {
              transformer: "lightningcss",
              lightningcss: { targets: cssTargets(), exclude: LIGHT_DARK_FEATURE },
          }
        : {};
}

/** Encode the baseline browsers as Lightning CSS targets, each version as major and minor bytes. */
function cssTargets(): Record<string, number> {
    return Object.fromEntries(
        BROWSER_TARGETS.map((target) => {
            // split a target such as "safari17.4" into its browser and version
            const match = /^([a-z]+)(\d+)(?:\.(\d+))?$/u.exec(target);
            if (match === null) {
                throw new TypeError(`unknown browser target: '${target}'`);
            }
            const [, browser = "", major = "0", minor = "0"] = match;

            return [browser, (Number(major) << 16) | (Number(minor) << 8)];
        }),
    );
}

/** The mode a build runs in, as bundlers' modes: production for a release, else development. */
export type BuildMode = "development" | "production";

/** The mode of a build by its version. */
export const BuildMode = {
    /** Take production for a release and development for source on its way to one. */
    of(version: string): BuildMode {
        return Version.isRelease(version) ? "production" : "development";
    },
};

/** Select standard package conditions for a runtime and build mode. */
export function runtimeConditions(runtime: Runtime, mode: BuildMode = "production"): string[] {
    switch (runtime) {
        case "browser":
            return ["browser", "module", mode];
        case "bun":
            return ["server", "bun", "node", "module", mode];
        // resolve as Wrangler does, falling back to a package's browser entry over its Node one
        case "workerd":
            return ["server", "worker", "workerd", "browser", "module", mode];
    }
}

/** The npm packages the machine's toolchain supplies to its builds, which no package bundles. */
export const TOOLCHAIN_PACKAGES: ReadonlySet<string> = new Set([
    // the compilers and the bundler
    "typescript",
    "rolldown",
    "vite",
    "lightningcss",
    "@solidjs/vite-plugin",
    "@solidjs/compiler",
    "@stylexswc/rs-compiler",
    // the image renderer
    "sharp",
    // the formatter
    "oxfmt",
]);

/** Identify modules a host supplies rather than a package: built-ins and Bun's own. */
export function isHostModule(specifier: string): boolean {
    return isBuiltin(specifier) || specifier === "bun" || specifier.startsWith("bun:");
}

/** Identify host modules the selected Destack runtime supplies, its Destack host's among them. */
export function isRuntimeModule(specifier: string, runtime: Runtime): boolean {
    return (
        specifier.startsWith(DESTACK_MODULE_SCHEME) ||
        (runtime === "bun" && (isHostModule(specifier) || isToolchainModule(specifier))) ||
        (runtime === "workerd" && WORKERD_SCHEME.test(specifier)) ||
        (runtime === "workerd" &&
            isBuiltin(specifier) &&
            WORKERD_NODE_MODULES.has(nth(specifier.replace(/^node:/u, "").split("/"), 0)))
    );
}

/** The type checks every package compiles under, the same as Destack's sources and templates. */
export const TYPE_CHECKS = {
    strict: true,
    noUncheckedIndexedAccess: true,
    exactOptionalPropertyTypes: true,
    noImplicitOverride: true,
    noPropertyAccessFromIndexSignature: true,
    noImplicitReturns: true,
    noFallthroughCasesInSwitch: true,
    allowUnreachableCode: false,
    allowUnusedLabels: false,
    noUncheckedSideEffectImports: true,
    erasableSyntaxOnly: true,
    verbatimModuleSyntax: true,
} as const;

/** The language libraries every package compiles against. */
export const TYPESCRIPT_LIBRARIES = [
    "ES2024",
    "ESNext.Array",
    "ESNext.TypedArrays",
    "ES2025.Collection",
    "ES2025.Promise",
    "ES2025.RegExp",
    "ESNext.Disposable",
] as const;

/** The web libraries code compiled for a browser or a document adds to the language libraries. */
export const DOM_LIBRARIES = ["DOM", "DOM.Iterable"] as const;

/** The compiler options every package compiles under, its type checks included. */
export const TYPESCRIPT_OPTIONS = {
    target: "ESNext",
    module: "Preserve",
    moduleResolution: "Bundler",
    allowImportingTsExtensions: true,
    noEmit: true,
    skipLibCheck: true,
    ...TYPE_CHECKS,
} as const;

/** The file with the shared compiler configuration every tsconfig.json extends, and its package. */
export const TYPESCRIPT_CONFIGURATION = {
    package: "@destack/package",
    file: "typescript.json",
} as const;

/** Identify a module of a package the machine's toolchain supplies. */
function isToolchainModule(specifier: string): boolean {
    return TOOLCHAIN_PACKAGES.has(DependencyName.of(specifier));
}
