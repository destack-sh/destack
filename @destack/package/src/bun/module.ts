import { isBuiltin } from "node:module";
import { nth } from "@destack/schema";
import { type Runtime, WORKERD_SCHEME } from "../runtime/index.ts";
import { DependencyName } from "../definition/package.ts";
import { DESTACK_MODULE_SCHEME, TOOLCHAIN_PACKAGES } from "../build/runtime.ts";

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

/** Identify a module of a package the machine's toolchain supplies. */
function isToolchainModule(specifier: string): boolean {
    return TOOLCHAIN_PACKAGES.has(DependencyName.of(specifier));
}
