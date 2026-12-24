import type { Authentication } from "@destack/access";
import type { Scheduler } from "@destack/environment";
import type { BuildReader } from "@destack/package/manifest";
import type { ServerRuntime } from "@destack/package/runtime";
import { type Digest, JsonValue, present } from "@destack/schema";
import type { InstanceExit, InstanceSpec, Runtime } from "../runtime/index.ts";
import { RuntimeRun } from "../runtime/run.ts";
import { Answer } from "@destack/object";
import type { RunFunction } from "@destack/object/workload";
import type { BuildStore } from "@destack/build/store";

/** Answer a call forwarded to an instance, in the partition it names. */
type TestServe = (instanceId: string, request: Request, partition?: string) => Promise<Response>;

/** A runtime recording the instances it starts and stops, and the calls forwarded to them. */
export class TestRuntime implements Runtime {
    /** The server runtime. */
    readonly name: ServerRuntime;
    /** The runs started, in order. */
    readonly started: InstanceSpec[] = [];
    /** The instances stopped, in order. */
    readonly stopped: string[] = [];
    /** The forwarded calls: instance, path, caller subject and authorization. */
    readonly forwarded: [string, string, string | null, string | null][] = [];
    /** The instances running now: those left running earlier, then each started and not stopped. */
    readonly #running: Set<string>;
    /** The scheduler a call's module import runs on. */
    readonly #scheduler: Scheduler;
    /** The builds whose image's root module a call imports. */
    readonly #builds: Pick<BuildStore, "root">;
    /** Answer a forwarded call as the instance. */
    readonly #serve: TestServe;

    /** Run instances as a server runtime, bun by default, importing on a world's scheduler. */
    constructor(options: {
        /** The scheduler a call's module import runs on. */
        readonly scheduler: Scheduler;
        /** The builds whose image's root module a call imports. */
        readonly builds: Pick<BuildStore, "root">;
        /** The server runtime, bun by default. */
        readonly name?: ServerRuntime;
        /** The instances an earlier process of its machine left running, none by default. */
        readonly earlier?: readonly string[];
        /** Answer a forwarded call as the instance, naming the instance by default. */
        readonly serve?: TestServe;
    }) {
        // store the runtime's name, the instances left running and the scheduler
        this.name = options.name ?? "bun";
        this.#running = new Set(options.earlier ?? []);
        this.#scheduler = options.scheduler;
        this.#builds = options.builds;
        this.#serve = options.serve ?? (async (instanceId) => Response.json({ instanceId }));
    }

    /** Record a run started, running it from then on. */
    async start(run: InstanceSpec): Promise<void> {
        this.started.push(run);
        this.#running.add(run.instanceId);
    }

    /** Record an instance stopped. */
    async stop(instanceId: string): Promise<void> {
        if (this.#running.delete(instanceId)) {
            this.stopped.push(instanceId);
        }
    }

    /** Report an instance running once started and until stopped. */
    isRunning(instanceId: string): boolean {
        return this.#running.has(instanceId);
    }

    /** Wait forever, as a recorded run ends only when stopped. */
    exited(): Promise<InstanceExit> {
        return new Promise(() => {});
    }

    /** Identify a running instance by its id as its secret. */
    identify(secret: string): InstanceSpec | undefined {
        return this.started.find((run) => run.instanceId === secret && this.isRunning(secret));
    }

    /** Record a forwarded call and answer it as the instance. */
    async fetch(
        instanceId: string,
        path: string,
        request: Request,
        authentication?: Authentication,
        partition?: string,
    ): Promise<Response> {
        // record the call, without a caller for a mount's anonymous one
        this.forwarded.push([
            instanceId,
            path,
            authentication?.caller.subject.id ?? null,
            request.headers.get("authorization"),
        ]);

        return await this.#serve(instanceId, request, partition);
    }

    /** Deliver no requests. */
    async deliver(instanceId: string): Promise<Response> {
        throw new TypeError(`the test runtime delivers nothing to '${instanceId}'`);
    }

    /** Run an export of an image's root module in this process, as the workspace installs it. */
    async run(
        image: Digest,
        path: string,
        name: string,
        input: readonly JsonValue[],
        functions: Readonly<Record<string, RunFunction>>,
    ): Promise<JsonValue> {
        return await runInProcess(
            await this.#builds.root(image),
            path,
            name,
            input,
            functions,
            this.#scheduler,
        );
    }
}

/** Run an export of a build's module by importing its package's export in this process. */
export async function runInProcess(
    build: BuildReader,
    path: string,
    name: string,
    input: readonly JsonValue[],
    functions: Readonly<Record<string, RunFunction>>,
    scheduler: Scheduler,
): Promise<JsonValue> {
    // find the export the module path belongs to, and import it by the package's name
    const outputs = await Promise.all(
        Object.keys(build.manifest.outputs).map((output) => build.output(output)),
    );
    const subpath = present(
        outputs
            .flatMap((output) => Object.entries(output.exports))
            .find(([, exported]) => exported.path === path)?.[0],
        `the export of ${path}`,
    );
    const specifier = `${build.manifest.package.name}${subpath.slice(1)}`;
    const module: unknown = await scheduler.run(() => import(specifier));
    const called: unknown =
        typeof module === "object" && module !== null ? Reflect.get(module, name) : undefined;
    if (typeof called !== "function") {
        throw new TypeError(`'${specifier}' must export a function '${name}'`);
    }

    // run it with its functions
    const run = new RuntimeRun(specifier, name, functions);
    const call = async (given: string, value: unknown) =>
        Answer.result(await run.call({ name: given, input: value }));
    try {
        return JsonValue.of(await Reflect.apply(called, undefined, [...input, call]));
    } finally {
        await run.close();
    }
}
