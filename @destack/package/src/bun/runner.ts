import { type Clock, HttpTransport } from "@destack/environment";
import { Failure } from "@destack/error";
import { schema } from "@destack/schema";
import { DependencyName } from "../definition/package.ts";
import { PackageError } from "../error/index.ts";
import { DevelopmentPath } from "../path/origin.ts";
import { dirname, join } from "node:path/posix";
import { pathToFileURL } from "node:url";
import type { Program } from "./program.ts";

/** The keys Vite's server transform reads a module's context by, in parameter order. */
const CONTEXT_KEYS = [
    "__vite_ssr_exports__",
    "__vite_ssr_import_meta__",
    "__vite_ssr_import__",
    "__vite_ssr_dynamic_import__",
    "__vite_ssr_exportAll__",
    "__vite_ssr_exportName__",
    "__rolldown_runtime__",
];

/** The schemes of modules the process loads itself: data and the runtime's builtins. */
const EXTERNAL_SCHEMES = /^(?:data|node|bun):/u;

/** The prefix Vite's server writes before a module id that is no file path. */
const ID_PREFIX = "/@id/";

/** The lines an evaluated body starts below its function's head, which source maps count. */
const START_OFFSET = 2;

/** The HTTP status of a server not serving yet, Service Unavailable (RFC 9110). */
const UNAVAILABLE_STATUS = 503;

/** An environment's answer to an invocation: its result, or its error. */
const Result = schema.union([
    schema.object({ result: schema.unknown() }),
    schema.object({ error: schema.looseObject({ message: schema.string() }) }),
]);

/** A module a development server answers: its transformed code, or an external module to import. */
const Module = schema.union([
    schema.object({ externalize: schema.string().min(1), type: schema.string() }),
    schema.object({
        id: schema.string().min(1),
        file: schema.string().nullable(),
        url: schema.string().min(1),
        code: schema.string(),
        /** Whether the server invalidated the module since the runner last read it. */
        invalidate: schema.boolean().exactOptional(),
    }),
]);
/** A module a development server answers. */
type Module = schema.Infer<typeof Module>;

/** A module's exports by name. */
export type ModuleExports = Record<string, unknown>;

/** A module runner evaluating a development server's modules, cached until cleared. */
export class ModuleRunner {
    /** Send a request to a path below the development server. */
    readonly #send: (path: string, options: RequestInit) => Promise<Response>;
    /** The environment of the development server whose modules it runs. */
    readonly #environment: string;
    /** The running program, whose own instances answer the packages it shares. */
    readonly #program: Program;
    /** The directory other packages resolve from, as a build's entry resolves them. */
    readonly #directory: string;
    /** The clock the runner waits out an unavailable server's stated waits on. */
    readonly #clock: Pick<Clock, "now" | "sleep">;
    /** Each module's exports, set before it evaluates so circular imports read them. */
    readonly #exports = new Map<string, ModuleExports>();
    /** Each module's evaluation, by its identifier. */
    readonly #evaluated = new Map<string, Promise<ModuleExports>>();
    /** Each module URL's identifier, so each URL is read once. */
    readonly #ids = new Map<string, string>();

    /** Run the modules a development server's environment answers, sending through a transport. */
    constructor(
        send: (path: string, options: RequestInit) => Promise<Response>,
        environment: string,
        program: Program,
        directory: string,
        clock: Pick<Clock, "now" | "sleep">,
    ) {
        // set the transport, the environment, how other packages resolve, and the clock
        this.#send = send;
        this.#environment = environment;
        this.#program = program;
        this.#directory = directory;
        this.#clock = clock;
    }

    /** Load at the first open of the environment's updates, then at each later open and change. */
    async follow(signal: AbortSignal, update: () => Promise<void>): Promise<void> {
        // open before the first load, so no change between the two goes unseen
        let isLoaded = false;
        while (!signal.aborted) {
            const opened = await this.#open(signal);

            // load at the first open, even a refused one, then at each reconnect, as Vite reloads
            if (typeof opened !== "number" || !isLoaded) {
                await update();
                isLoaded = true;
            }

            // wait out the server's stated wait
            if (typeof opened === "number") {
                await this.#clock.sleep(opened, signal);
            }
            // update at each change until the stream ends
            else {
                await this.#read(opened, update);
            }
        }
    }

    /** Open the environment's update stream, else the wait its unavailable server states. */
    async #open(signal: AbortSignal): Promise<ReadableStream<Uint8Array> | number> {
        // ask for the stream, after the pauses the call already waited
        const answered = await this.#call(`${DevelopmentPath.events}${this.#environment}`, {
            signal,
        });
        const { body } = answered;

        // answer the wait an unavailable server states, as every development 503 states one
        const wait =
            answered.status === UNAVAILABLE_STATUS
                ? HttpTransport.retryAfter(answered, this.#clock.now())
                : undefined;
        if (wait !== undefined) {
            await body?.cancel();

            return wait;
        }
        // refuse a 503 without its wait, which would ask again at once
        else if (answered.status === UNAVAILABLE_STATUS) {
            throw PackageError.of(
                "DEVELOPMENT_BROKEN",
                "development updates answered '503' without Retry-After",
            );
        }
        // refuse any other failed answer
        else if (!answered.ok || body === null) {
            throw PackageError.of(
                "DEVELOPMENT_BROKEN",
                `development updates answered '${answered.status}'`,
            );
        }

        return body;
    }

    /** Update once per chunk carrying changes, until the stream ends or its server closes it. */
    async #read(body: ReadableStream<Uint8Array>, update: () => Promise<void>): Promise<void> {
        // split the stream into events
        const decoder = new TextDecoder();
        let pending = "";
        try {
            for await (const chunk of body) {
                pending += decoder.decode(chunk, { stream: true });
                const events = pending.split("\n\n");
                pending = events.pop() ?? "";
                if (events.some((event) => event.startsWith("data:"))) {
                    await update();
                }
            }
        } catch (error) {
            // end at a closed socket or dropped stream, failing on anything else
            if (Failure.condition(Failure.of(error)) !== "UNAVAILABLE") {
                throw error;
            }
        }
    }

    /** Ask the environment to run a function, failing on a refused or failed call. */
    async #invoke(name: string, data: readonly unknown[]): Promise<unknown> {
        // post the invocation as Vite's transport does
        const payload = { type: "custom", event: "vite:invoke", data: { id: "send", name, data } };
        const answered = await this.#call(`${DevelopmentPath.invoke}${this.#environment}`, {
            method: "POST",
            body: JSON.stringify(payload),
        });
        if (!answered.ok) {
            throw PackageError.of(
                "DEVELOPMENT_BROKEN",
                `development module '${String(data[0])}' is broken: its machine answered '${answered.status}' with '${await answered.text()}'`,
            );
        }

        // answer its result, refusing its error
        const result = Result.parse(await answered.json());
        if ("error" in result) {
            throw PackageError.of(
                "DEVELOPMENT_BROKEN",
                `development module '${String(data[0])}' is broken: ${result.error.message}`,
            );
        }

        return result.result;
    }

    /** Send a request below the development server, refusing a call that fails to reach it. */
    async #call(path: string, options: RequestInit): Promise<Response> {
        try {
            return await this.#send(path, options);
        } catch (cause) {
            throw PackageError.of(
                "DEVELOPMENT_BROKEN",
                `development path '${path}' is broken: ${Failure.of(cause).message}`,
                { cause },
            );
        }
    }

    /** Import a module by its URL, evaluating it and its imports once. */
    async import(url: string): Promise<ModuleExports> {
        return await this.#request(url, undefined, []);
    }

    /** Forget every evaluated module, so the next import evaluates them anew. */
    clear(): void {
        this.#exports.clear();
        this.#evaluated.clear();
        this.#ids.clear();
    }

    /** Fetch a module and evaluate it once, answering a circular import its exports so far. */
    async #request(
        given: string,
        importer: string | undefined,
        stack: readonly string[],
    ): Promise<ModuleExports> {
        // strip Vite's id prefix from package imports, as Vite's runner does
        const unwrapped = given.startsWith(ID_PREFIX) ? given.slice(ID_PREFIX.length) : given;
        const isPackage = DependencyName.safeParse(DependencyName.of(unwrapped)).success;
        const url = ModuleRunner.#isExternal(unwrapped) || isPackage ? unwrapped : given;

        // answer a module module before by its evaluation, unless a circular import asks for it
        const known = this.#ids.get(url);
        const evaluating = known === undefined ? undefined : this.#evaluated.get(known);
        if (known !== undefined && evaluating !== undefined) {
            const partial = this.#exports.get(known);

            return partial !== undefined && stack.includes(known) ? partial : await evaluating;
        }

        // import external modules and packages the program shares directly, else fetch the module
        const options = { cached: false, startOffset: START_OFFSET };
        const isShared = isPackage && this.#program.shares(url);
        const fetched =
            ModuleRunner.#isExternal(url) || isShared
                ? { externalize: url, type: "builtin" }
                : Module.parse(await this.#invoke("fetchModule", [url, importer, options]));

        // import another package the server keeps external at its build, not at its source
        const module =
            isPackage && !isShared && "externalize" in fetched
                ? { externalize: this.#resolve(url, importer), type: fetched.type }
                : fetched;
        const id = "externalize" in module ? module.externalize : module.id;
        this.#ids.set(url, id);

        // answer a circular import its exports so far, else the module's one evaluation
        const partial = this.#exports.get(id);
        if (partial !== undefined && stack.includes(id)) {
            return partial;
        }
        const evaluated =
            this.#evaluated.get(id) ?? this.#evaluate(module, id, url, importer, [...stack, id]);
        this.#evaluated.set(id, evaluated);

        return await evaluated;
    }

    /** Evaluate a module module, importing an external one natively. */
    async #evaluate(
        module: Module,
        id: string,
        url: string,
        importer: string | undefined,
        stack: readonly string[],
    ): Promise<ModuleExports> {
        // import a package the program shares as its instance, else a builtin or a build natively
        if ("externalize" in module) {
            const imported = this.#program.shares(module.externalize)
                ? await this.#program.module(module.externalize)
                : await ModuleRunner.#importNative(module.externalize, stack);
            const exports = ModuleRunner.#exportsOf(imported, id);
            this.#exports.set(id, exports);

            return exports;
        }

        // pass the module its context
        const exports: ModuleExports = {};
        this.#exports.set(id, exports);
        const file = module.file ?? id;
        const request = (dependency: string) => this.#request(dependency, file, stack);
        const dynamic = (dependency: string) =>
            request(dependency.startsWith(".") ? join(dirname(url), dependency) : dependency);
        const meta = {
            url: pathToFileURL(file).href,
            filename: file,
            dirname: dirname(file),
            env: { MODE: "development", DEV: true, PROD: false, SSR: true, BASE_URL: "/" },
        };

        // export each name another module exports, and each name the module defines
        const exportAll = (source: ModuleExports) => {
            for (const key of Object.keys(source).filter((name) => name !== "default")) {
                if (!Object.hasOwn(exports, key)) {
                    Object.defineProperty(exports, key, {
                        enumerable: true,
                        get: () => source[key],
                    });
                }
            }
        };
        const exportName = (name: string, getter: () => unknown) =>
            Object.defineProperty(exports, name, {
                enumerable: true,
                configurable: true,
                get: getter,
            });

        // evaluate its body strictly in an async function
        const body = `"use strict";\nreturn (async () => {\n${module.code}\n})();`;
        const context = [exports, meta, request, dynamic, exportAll, exportName, undefined];
        // oxlint-disable-next-line typescript/no-implied-eval -- the runner evaluates transformed modules
        const evaluate = new Function(...CONTEXT_KEYS, body);
        const running: unknown = Reflect.apply(evaluate, undefined, context);
        await running;

        return exports;
    }

    /** Resolve another package to its build, as the build's own directory finds it. */
    #resolve(specifier: string, importer: string | undefined): string {
        // refuse a package the build's directory lacks, naming its importer
        try {
            return pathToFileURL(this.#program.loader.resolve(specifier, this.#directory)).href;
        } catch (cause) {
            throw PackageError.of(
                "DEVELOPMENT_BROKEN",
                `package '${specifier}' of '${importer ?? "the entry"}' is invalid: missing from '${this.#directory}'`,
                { cause },
            );
        }
    }

    /** Import a module natively, naming its import chain when it cannot. */
    static async #importNative(specifier: string, stack: readonly string[]): Promise<unknown> {
        try {
            const imported: unknown = await import(specifier);

            return imported;
        } catch (cause) {
            throw new TypeError(
                `dependency '${specifier}' did not load: imported by '${stack.slice(0, -1).join("' < '")}': '${String(cause)}'`,
                { cause },
            );
        }
    }

    /** Report whether a module loads without asking the server: data or a builtin. */
    static #isExternal(url: string): boolean {
        return EXTERNAL_SCHEMES.test(url);
    }

    /** Read an imported namespace as exports, refusing anything else. */
    static #exportsOf(imported: unknown, id: string): ModuleExports {
        if (!ModuleRunner.#isExports(imported)) {
            throw new TypeError(`module '${id}' imported no namespace`);
        }

        return imported;
    }

    /** Report whether a value is a module's exports. */
    static #isExports(value: unknown): value is ModuleExports {
        return typeof value === "object" && value !== null;
    }
}
