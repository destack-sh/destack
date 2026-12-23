import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadTransforms } from "@destack/build/local";
import { BunEnvironment } from "@destack/environment/bun";
import {
    type AfterTransform,
    DirectoryTransformCache,
    registerAfterTransform,
} from "@destack/package/bun";
import { Resolver } from "@destack/package/resolver";
import { Digest } from "@destack/schema";
import { readFont } from "../build/font.ts";

/** Minimal Vite/Rolldown plugin shape consumed by the DOM Bun preload. */
interface TransformPlugin {
    /** Optional transform hook (function or object with handler). */
    readonly transform?: unknown;
}

/** Flatten nested Vite PluginOption values into concrete TransformPlugin entries. */
async function collectPlugins(
    option: unknown,
    root: string,
    isServer: boolean,
    collected: TransformPlugin[],
): Promise<void> {
    // resolve promises and recurse through nested plugin arrays
    const resolved: unknown = await option;
    if (Array.isArray(resolved)) {
        for (const each of resolved) {
            await collectPlugins(each, root, isServer, collected);
        }
    } else if (typeof resolved === "object" && resolved !== null) {
        const resolvedHook: unknown = Reflect.get(resolved, "configResolved");
        if (typeof resolvedHook === "function") {
            await Reflect.apply(resolvedHook, resolved, [
                {
                    command: "serve",
                    root,
                    base: "/",
                    mode: "development",
                    build: { ssr: isServer },
                },
            ]);
        }
        collected.push(resolved);
    }
}

/** Run the package's Solid + StyleX transforms with a content-addressed disk cache. */
async function registerDomTransforms(): Promise<void> {
    // select Bun, DOM, server, or hydration transform mode and load console/window hooks
    const environment = BunEnvironment.system;
    const mode = environment.process.variables["DESTACK_TEST_TRANSFORM_MODE"] ?? "dom";
    const isBun = mode === "bun";
    const isServer = mode === "server" || isBun;
    const isHydration = mode === "hydration";
    if (!isBun) {
        await import("./console.ts");
    }
    if (!isServer) {
        await import("./window.ts");
    }

    // load the package's build transforms once per test process (outside onLoad to avoid loader deadlock)
    const root = environment.process.workingDirectory;
    const source = environment.process.variables["DESTACK_VERSION"] ?? "0.0.0-dev";
    const resolver = await Resolver.host(environment.files, source);
    const raw = await loadTransforms(
        {
            directory: root,
            runtime: isServer ? "bun" : "browser",
            server: isServer || isHydration,
            environment,
        },
        resolver,
    );
    const plugins: TransformPlugin[] = [];
    await collectPlugins(raw, root, isServer, plugins);

    // resolve the framework, ignore CSS imports and compile `?font` imports as fontPlugin does
    await environment.process.runtime.plugin({
        name: "destack-dom-assets",
        setup(build) {
            // resolve the framework from this installation, as an app's folder has none
            build.onResolve({ filter: /^(?:solid-js|@solidjs\/web)(?:\/|$)/u }, ({ path }) => ({
                path: fileURLToPath(import.meta.resolve(path)),
            }));

            // load styles as nothing and fonts as their metrics
            build.onLoad({ filter: /\.css$/u }, () => ({ contents: "", loader: "js" }));
            build.onResolve({ filter: /\?font$/u }, ({ path, importer }) => {
                const specifier = path.slice(0, -"?font".length);
                const resolved = specifier.startsWith(".")
                    ? resolve(dirname(importer), specifier)
                    : createRequire(importer).resolve(specifier);

                return { path: resolved, namespace: "destack-font" };
            });
            build.onLoad({ filter: /.*/u, namespace: "destack-font" }, async ({ path }) => {
                const bytes = await environment.files.readFile(path);
                const font = await readFont(bytes);

                return {
                    contents: `export default { ...${JSON.stringify(font)}, url: ${JSON.stringify(`/@fs${path}`)} };\n`,
                    loader: "js",
                };
            });
        },
    });

    // cache transformed Solid/StyleX modules on disk by mode, source version, path, and content hash
    const cacheDirectory = join(await environment.files.cacheDirectory(), "destack", "dom-modules");
    const cache = new DirectoryTransformCache(cacheDirectory, environment);
    const after: AfterTransform = async (code, path) => {
        // skip plain TypeScript files that use neither JSX, StyleX, nor browser import.meta.url assets
        const hasBrowserUrl = !isServer && code.includes("import.meta.url");
        const needsPlugins =
            /\.(tsx|stylex\.ts)$/u.test(path) ||
            code.includes("stylex") ||
            code.includes("@destack/style");
        if (!needsPlugins && !hasBrowserUrl) {
            return undefined;
        }
        if (!needsPlugins) {
            return {
                contents: code.replaceAll(
                    "import.meta.url",
                    JSON.stringify(`http://localhost/@fs${path}`),
                ),
                loader: "ts",
            };
        }

        // read from disk cache on hit
        const key = await Digest.of(`v2\0${mode}\0${source}\0${path}\0${code}`, environment.crypto);
        const cached = await cache.read(key);
        if (cached !== undefined) {
            return { contents: new TextDecoder().decode(cached), loader: "ts" };
        }

        // run Solid + StyleX transforms and rewrite browser import.meta.url to http://localhost/@fs
        let current = code;
        if (hasBrowserUrl) {
            current = current.replaceAll(
                "import.meta.url",
                JSON.stringify(`http://localhost/@fs${path}`),
            );
        }
        for (const plugin of plugins) {
            const rawTransform = plugin.transform;
            if (typeof rawTransform === "object" && rawTransform !== null) {
                const filter: unknown = Reflect.get(rawTransform, "filter");
                if (!matchesFilter(filter, path)) {
                    continue;
                }
            }
            const handler: unknown =
                typeof rawTransform === "function"
                    ? rawTransform
                    : typeof rawTransform === "object" && rawTransform !== null
                      ? Reflect.get(rawTransform, "handler")
                      : undefined;
            if (typeof handler !== "function") {
                continue;
            }
            const result: unknown = await Reflect.apply(
                handler,
                {
                    environment: {
                        name: isServer ? "ssr" : "client",
                        config: { consumer: isServer ? "server" : "client" },
                    },
                    error: (message: string) => {
                        throw new Error(message);
                    },
                    warn: () => {},
                },
                [current, path, { ssr: isServer }],
            );
            if (typeof result === "string") {
                current = result;
            } else if (typeof result === "object" && result !== null) {
                const nextCode: unknown = Reflect.get(result, "code");
                if (typeof nextCode === "string") {
                    current = nextCode;
                }
            }
        }
        await cache.write(key, new TextEncoder().encode(current));

        return { contents: current, loader: "ts" };
    };
    registerAfterTransform(after);
}

/** Check a Vite/Rolldown hook filter (`{ id: RegExp | string | ... }`) against a module path. */
function matchesFilter(filter: unknown, path: string): boolean {
    if (typeof filter !== "object" || filter === null) {
        return true;
    }
    const id: unknown = Reflect.get(filter, "id");
    if (id === undefined) {
        return true;
    }
    if (id instanceof RegExp) {
        return id.test(path);
    }
    if (typeof id === "string") {
        return path.includes(id);
    }
    if (Array.isArray(id)) {
        return id.some((each) =>
            each instanceof RegExp ? each.test(path) : path.includes(String(each)),
        );
    }
    if (typeof id === "object" && id !== null) {
        const include: unknown = Reflect.get(id, "include");
        const exclude: unknown = Reflect.get(id, "exclude");
        const testPattern = (pattern: unknown): boolean =>
            pattern instanceof RegExp
                ? pattern.test(path)
                : typeof pattern === "string"
                  ? path.includes(pattern)
                  : Array.isArray(pattern)
                    ? pattern.some(testPattern)
                    : false;
        if (exclude !== undefined && testPattern(exclude)) {
            return false;
        }
        if (include !== undefined && !testPattern(include)) {
            return false;
        }
    }

    return true;
}

await registerDomTransforms();
