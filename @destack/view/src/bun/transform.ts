import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Environment } from "@destack/environment";
import type { BunEnvironment } from "@destack/environment/bun";
import { DirectoryTransformCache } from "@destack/package/bun";
import { Resolver } from "@destack/package/resolver";
import { Digest, present, schema } from "@destack/schema";

/** The schema of what a module compiles for. */
export const TransformMode = schema.enum(["dom", "hydration", "server", "bun"]);
/** What a module compiles for. */
export type TransformMode = schema.Infer<typeof TransformMode>;

/** What a view's transform opens with. */
export interface ViewTransformOptions {
    /** What modules compile for. */
    readonly mode: TransformMode;
    /** The directory of the package whose build extensions compile. */
    readonly directory: string;
    /** The process's environment. */
    readonly environment: BunEnvironment;
}

/** The part of a bundler plugin the transform runs. */
interface TransformPlugin {
    /** Optional transform hook (function or object with handler). */
    readonly transform?: unknown;
}

/** The Solid and StyleX compilers over the modules a process loads, cached on disk by content. */
export class ViewTransform {
    /** What the transform opened with. */
    readonly #options: ViewTransformOptions;
    /** The resolver finding the compilers. */
    readonly #resolver: Resolver;
    /** The person's compiled modules. */
    readonly #cache: DirectoryTransformCache;
    /** The digest of the compilers. */
    readonly #digest: Digest;
    /** The compilers, once a module missed the cache. */
    #plugins: Promise<readonly TransformPlugin[]> | undefined;

    /** Keep the parts `open` read. */
    private constructor(
        options: ViewTransformOptions,
        resolver: Resolver,
        cache: DirectoryTransformCache,
        digest: Digest,
    ) {
        // keep the options and what they opened
        this.#options = options;
        this.#resolver = resolver;
        this.#cache = cache;
        this.#digest = digest;
    }

    /** Whether modules render to text. */
    get #isServer(): boolean {
        return this.#options.mode === "server" || this.#options.mode === "bun";
    }

    /** Open the person's cache and digest the compilers. */
    static async open(options: ViewTransformOptions): Promise<ViewTransform> {
        // find the compilers of the version the process runs
        const { environment } = options;
        const { version } = import.meta.destack.package;
        const resolver = await Resolver.host(environment.files, version);
        const cache = await DirectoryTransformCache.user(environment);
        const digest = await digestTransforms(resolver, environment);

        return new ViewTransform(options, resolver, cache, digest);
    }

    /** Compile a module, or read it from the cache. */
    async compile(code: string, path: string): Promise<string> {
        // read the cache by mode, compilers, source version, path and content
        const { mode, environment } = this.#options;
        const { version } = import.meta.destack.package;
        const key = await Digest.of(
            [this.#digest, mode, version, path, code].join("\0"),
            environment.crypto,
        );
        const cached = await this.#cache.read(key);
        if (cached !== undefined) {
            return new TextDecoder().decode(cached);
        }

        // run each compiler on what the one before it returned
        let current = code;
        for (const { transform } of await this.load()) {
            current = await runTransform(transform, current, path, this.#isServer);
        }
        await this.#cache.write(key, new TextEncoder().encode(current));

        return current;
    }

    /** Load the compilers once, which a module missing the cache does. */
    async load(): Promise<readonly TransformPlugin[]> {
        this.#plugins ??= this.#collect();

        return await this.#plugins;
    }

    /** Collect the compilers the package's build extensions declare. */
    async #collect(): Promise<readonly TransformPlugin[]> {
        // import the build's code here, so a process that compiles nothing starts without it
        const { loadTransforms } = await import("@destack/build/local");
        const { mode, directory, environment } = this.#options;
        const extensions = await loadTransforms(
            {
                directory,
                runtime: this.#isServer ? "bun" : "browser",
                server: mode !== "dom",
                environment,
            },
            this.#resolver,
        );
        const plugins: TransformPlugin[] = [];
        await collectPlugins(extensions, directory, this.#isServer, plugins);

        return plugins;
    }
}

/** Run a plugin's transform hook on a module its filter takes, answering the code after it. */
async function runTransform(
    transform: unknown,
    code: string,
    path: string,
    isServer: boolean,
): Promise<string> {
    // read the hook, or its handler behind a filter
    const isObject = typeof transform === "object" && transform !== null;
    if (isObject && !matchesFilter(Reflect.get(transform, "filter"), path)) {
        return code;
    }
    const handler: unknown = isObject ? Reflect.get(transform, "handler") : transform;
    if (typeof handler !== "function") {
        return code;
    }

    // run it as the bundler does
    const context = {
        environment: {
            name: isServer ? "ssr" : "client",
            config: { consumer: isServer ? "server" : "client" },
        },
        error: (message: string) => {
            throw new Error(message);
        },
        warn: () => {},
    };
    const result: unknown = await Reflect.apply(handler, context, [code, path, { ssr: isServer }]);

    // read the code it returned as text or in an object
    const next: unknown =
        typeof result === "object" && result !== null ? Reflect.get(result, "code") : result;

    return typeof next === "string" ? next : code;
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

/** Digest the code of the build extensions and the versions of their compilers. */
async function digestTransforms(
    resolver: Resolver,
    { files, crypto }: Pick<Environment<"files">, "files" | "crypto">,
): Promise<Digest> {
    // list this module and those of the extensions
    const view = fileURLToPath(import.meta.resolve("../build"));
    const style = dirname(fileURLToPath(import.meta.resolve("@destack/style/build")));
    const modules = [fileURLToPath(import.meta.url)];
    for (const directory of [view, style]) {
        const entries = await files.readDirectory(directory, { recursive: true });
        const names = entries
            .map((entry) => entry.name)
            .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"));
        modules.push(...names.toSorted().map((name) => join(directory, name)));
    }

    // list the manifest of each compiler, installed beside the package that runs it
    const plugin = present(
        await resolver.directory("@solidjs/vite-plugin", view),
        "Solid's plugin",
    );
    const compiler = present(
        await resolver.directory("@solidjs/compiler", plugin),
        "Solid's compiler",
    );
    const stylex = present(
        await resolver.directory("@stylexswc/rs-compiler", style),
        "the style compiler",
    );
    const manifests = [plugin, compiler, stylex].map((directory) =>
        join(directory, "package.json"),
    );

    // digest their texts in that order
    const texts = await Promise.all(
        [...modules, ...manifests].map((path) => files.readTextFile(path)),
    );

    return await Digest.of(texts.join("\0"), crypto);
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
