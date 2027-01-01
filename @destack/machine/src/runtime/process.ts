import type { Program } from "@destack/package/bun";
import { Answer, RequestBody } from "@destack/object";
import { Authentication } from "@destack/access";
import { dirname, join } from "node:path";
import { Deadline, type Environment, Pipe, abortable } from "@destack/environment";
import { BuildTree, type LocalBuildStore } from "@destack/build/store";
import { DependencyName } from "@destack/package";
import { PackageFile } from "@destack/package/file";
import { BuildImage, BuildManifest, type BuildReader } from "@destack/package/manifest";
import { Sandbox, SandboxCgroup, type SandboxLimits, type SandboxOptions } from "@destack/sandbox";
import { type Digest, type Identifier, JsonValue, present, schema } from "@destack/schema";
import type { Deriver } from "@destack/identity";
import {
    WORKLOAD_EXPORT,
    type WorkloadStart,
    type WorkloadTelemetry,
    type RunImport,
} from "@destack/object/workload";
import type { ProcessWorkload } from "@destack/object/workload";
import {
    type InstanceExit,
    InstanceSpec,
    InstanceRegistry,
    type Runtime,
    WorkloadRequest,
} from "./runtime.ts";
import { ExportRun } from "./run.ts";
import { Failure } from "@destack/error";
import { type InstanceLayout, WorkloadSandbox } from "./sandbox.ts";
import { TelemetryScope } from "@destack/telemetry";
import { MachineError } from "../error/index.ts";

/** The server runtime this runtime runs instances on. */
const BUN_RUNTIME = "bun";

/** How long a runner may take to serve, in milliseconds. */
const START_TIMEOUT_MILLISECONDS = 10_000;

/** The origin of the requests a runner serves on its Unix socket, which the socket alone routes. */
const RUNNER_ORIGIN = "http://localhost";

/** How long a stopping runner may drain before it is killed, in milliseconds. */
const STOP_TIMEOUT_MILLISECONDS = 15_000;

/**
 * The program of a sandboxed run, which calls the export and writes its result.
 *
 * Each side writes one JSON value a line.
 * The export takes a function after its input that calls one of the run's imports by name.
 * What the code logs goes to the errors.
 */
const RUN_PROGRAM = `
for (const level of ["log", "info", "debug"]) {
    console[level] = console.error;
}
const write = (value) =>
    new Promise((resolve) => process.stdout.write(JSON.stringify(value) + "\\n", resolve));
const waiting = new Map();
const lines = (await import("node:readline")).createInterface({ input: process.stdin })[Symbol.asyncIterator]();
const { module, name, input } = JSON.parse((await lines.next()).value);
let count = 0;
const call = (name, input) =>
    new Promise((resolve, reject) => {
        const id = count++;
        waiting.set(id, { resolve, reject });
        void write({ id, call: { name, input } });
    });
void (async () => {
    for await (const line of lines) {
        const { id, outcome } = JSON.parse(line);
        const { resolve, reject } = waiting.get(id);
        waiting.delete(id);
        if ("error" in outcome) {
            reject(Object.assign(new Error(outcome.error.message), outcome.error));
        } else {
            resolve(outcome.result);
        }
    }
})();
const exported = (await import(module))[name];
if (typeof exported !== "function") {
    throw new TypeError(\`\${module} must export a function \${name}\`);
}
await write({ result: (await exported(...input, call)) ?? null });
process.exit(0);
`;

/** A place in the code within the errors of a run, such as "at list (server.js:3:9)". */
const FRAME = /^\s+at (?:async )?[\w.<> ]*\(?[^\s()]+:\d+:\d+\)?$/u;

/** A line of a sandboxed run: a call of an import, or its result. */
const RunLine = schema.union([
    schema.object({
        /** The call's number, which its outcome has too. */
        id: schema.number().int(),
        /** The call. */
        call: schema.json(),
    }),
    schema.object({
        /** The result. */
        result: schema.json(),
    }),
]);

/** The workload a Bun build's entry exports, which a runtime starts in this process. */
type HostedWorkload = Pick<ProcessWorkload, "start">;

/** How a runtime isolates its runners: in sandboxed processes, or in this process. */
export type Isolation = "sandbox" | "host";

/** A runner of one instance. */
interface Runner {
    /** The instance's spec. */
    readonly spec: InstanceSpec;
    /** The secret the machine and the runner prove each other's requests with. */
    readonly secret: string;
    /** Send a request to the runner. */
    readonly send: (request: Request) => Promise<Response>;
    /** Drain the runner, stopping it once the drain runs out. */
    readonly stop: () => Promise<void>;
}

/** The calls a handler runs and the timer that ends its idle time. */
interface HandlerActivity {
    /** The calls whose answers are not sent yet. */
    calls: number;
    /** The timer that returns the handler to standby, absent during a call. */
    timer: ReturnType<Environment["clock"]["setTimeout"]> | undefined;
}

/** How long an idle handler runs before returning to standby: 1 minute, as a start takes 0.1 s. */
const HANDLER_IDLE_MILLISECONDS = 60_000;

/** Run instances on Bun on this machine, each sandboxed or in this process. */
export class ProcessRuntime implements Runtime {
    /** The server runtime. */
    readonly name = BUN_RUNTIME;
    /** The directory of each instance's files. */
    readonly #directory: string;
    /** The machine's store of builds, with every build's closure. */
    readonly #packages: LocalBuildStore;
    /** The modules this process shares with the servers it loads: the builtins. */
    readonly #program: Program;
    /** The machine's egress of a space's instances, below which they call addresses. */
    readonly #egress: (scope: Identifier<"space">) => string;
    /** How each installation batches its telemetry. */
    readonly #workloadTelemetry: WorkloadTelemetry;
    /** Resolve the public URL an installation's instances serve at. */
    readonly #url: (
        scope: Identifier<"space">,
        installation: Identifier<"installation">,
    ) => Promise<string>;
    /** Read the origin of the universe the installations live in. */
    readonly #universe: () => Promise<string>;
    /** Record a line a runner writes to standard error. */
    readonly #output: (spec: InstanceSpec, line: string) => void;
    /** Read the identity of an instance's space, which its installation's root derives from. */
    readonly #identity: (scope: Identifier<"space">) => Promise<Pick<Deriver, "derive">>;
    /** The runners starting and running. */
    readonly #registry: InstanceRegistry<Runner>;
    /** Each image's tree, by digest, shared by its starts and calls. */
    readonly #trees = new Map<Digest, Promise<BuildTree>>();
    /** Each image's addon check, by digest, shared by its starts. */
    readonly #addons = new Map<Digest, Promise<void>>();
    /** The host the runners run on: its files, processes and clock. */
    readonly #environment: Environment<"files" | "process" | "host">;
    /** How the runners are isolated. */
    readonly #isolation: Isolation;
    /** Whether to restrict sandboxed workload egress to public addresses only. */
    readonly #isPublicOnly: boolean;
    /** Optional cgroups v2 resource limits applied to Linux sandboxes. */
    readonly #sandboxLimits: SandboxLimits | undefined;

    /** The runtime's spans and durations. */
    readonly #scope: TelemetryScope;

    /** Root export modules cached by image digest and export specifier. */
    readonly #modules: Map<string, Promise<unknown>>;
    /** How long an idle handler runs before returning to standby. */
    readonly #handlerIdleMilliseconds: number;
    /** The calls and idle timer of each handler, by instance. */
    readonly #handlers = new Map<string, HandlerActivity>();

    /** Run instances below a directory, calling addresses through the machine's egress. */
    constructor(options: {
        /** The directory of each instance's files. */
        readonly directory: string;
        /** The machine's store of builds, with every build's closure. */
        readonly packages: LocalBuildStore;
        /** The modules this process shares with the servers it loads: the builtins. */
        readonly program: Program;
        /** The machine's egress of a space's instances, below which they call addresses. */
        readonly egress: (scope: Identifier<"space">) => string;
        /** How each installation batches its telemetry. */
        readonly workloadTelemetry: WorkloadTelemetry;
        /** Resolve the public URL an installation's instances serve at. */
        readonly url: (
            scope: Identifier<"space">,
            installation: Identifier<"installation">,
        ) => Promise<string>;
        /** Read the origin of the universe the installations live in. */
        readonly universe: () => Promise<string>;
        /** Record a line a runner writes to standard error. */
        readonly output: (spec: InstanceSpec, line: string) => void;
        /** Read the identity of an instance's space, which its installation's root derives from. */
        readonly identity: (scope: Identifier<"space">) => Promise<Pick<Deriver, "derive">>;
        /** The host the runners run on: its files, processes and clock. */
        readonly environment: Environment<"files" | "process" | "host">;
        /** How the runners are isolated. */
        readonly isolation: Isolation;
        /** Whether to restrict sandboxed workload egress to public addresses only. */
        readonly isPublicOnly: boolean;
        /** Optional cgroups v2 resource limits applied to Linux sandboxes. */
        readonly sandboxLimits?: SandboxLimits;
        /** Shared immutable module cache reused across runtimes when given. */
        readonly modules?: Map<string, Promise<unknown>>;
        /** How long an idle handler runs before returning to standby. */
        readonly handlerIdleMilliseconds?: number;
    }) {
        // set the directory, the egress, the output and the spaces' identities
        this.#directory = options.directory;
        this.#packages = options.packages;
        this.#program = options.program;
        this.#egress = options.egress;
        this.#workloadTelemetry = options.workloadTelemetry;
        this.#url = options.url;
        this.#universe = options.universe;
        this.#output = options.output;
        this.#identity = options.identity;
        this.#environment = options.environment;
        this.#isolation = options.isolation;
        this.#isPublicOnly = options.isPublicOnly;
        this.#sandboxLimits = options.sandboxLimits;
        this.#scope = TelemetryScope.of(import.meta.destack.package, options.environment.telemetry);
        this.#registry = new InstanceRegistry(BUN_RUNTIME, options.environment.telemetry);
        this.#modules = options.modules ?? new Map<string, Promise<unknown>>();
        this.#handlerIdleMilliseconds =
            options.handlerIdleMilliseconds ?? HANDLER_IDLE_MILLISECONDS;
    }

    /** Import an export of an image's root with this process's builtins, absent for none. */
    import(image: Digest, specifier: string): Promise<unknown> {
        // reuse an immutable export already imported by this runtime
        const key = `${image}\0${specifier}`;
        const cached = this.#modules.get(key);
        if (cached !== undefined) {
            return cached;
        }
        const loading = this.#scope
            .span("destack.runtime.import", {}, async () => {
                // take none of a root without the export
                const read = await this.#packages.image(image);
                const build = await this.#packages.contents(read.root);
                const exported = (await build.exports(BUN_RUNTIME))[specifier];
                if (exported === undefined) {
                    return undefined;
                }

                // import a builtin's export as this process's own instance in one real operation, never a second copy
                const shared = ProcessRuntime.#shared(build.manifest.package.name, specifier);
                if (this.#program.shares(shared)) {
                    return await this.#environment.scheduler.run(() =>
                        this.#program.module(shared),
                    );
                }

                // link the builtins to this process's own and import the export
                const [directory, imports] = await Promise.all([
                    this.#build(image),
                    this.#imports(read, specifier),
                ]);

                // load the modules as one real operation, completed in order whether the host loaded them before or not
                return await this.#environment.scheduler.run(async () => {
                    await this.#program.link(imports);
                    const module: unknown = await import(join(directory, exported.path));

                    return module;
                });
            })
            .catch((error: unknown) => {
                this.#modules.delete(key);
                throw error;
            });
        this.#modules.set(key, loading);

        return loading;
    }

    /** List the program's modules that an export of an image's root imports, through its builds. */
    async #imports(image: BuildImage, subpath: string): Promise<ReadonlySet<string>> {
        // link the builtins to the host's builds, as the placed tree does
        const host = await this.#packages.host(image);

        // follow each export once, from the root's
        const modules = new Set<string>();
        const keys = new Set<string>();
        const pending = [{ build: image.root, subpath }];
        for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
            const key = `${next.build} ${next.subpath}`;
            if (keys.has(key)) {
                continue;
            }
            keys.add(key);

            // read the export's imports, those of every export for an npm package
            const reader = await this.#packages.contents(next.build);
            const exports = await reader.exports(BUN_RUNTIME);
            const { name } = reader.manifest.package;
            const entries = BuildManifest.isPackage(reader.manifest)
                ? [present(exports[next.subpath], `the export '${next.subpath}' of '${name}'`)]
                : Object.values(exports);
            const imports = entries.flatMap((entry) => entry.imports);

            // take the program's modules, and follow the others to the builds the image links
            for (const specifier of imports) {
                const build = BuildImage.resolve(host, next.build, DependencyName.of(specifier));
                if (this.#program.shares(specifier)) {
                    modules.add(specifier);
                } else if (build !== undefined) {
                    pending.push({ build, subpath: DependencyName.subpath(specifier) });
                }
            }
        }

        return modules;
    }

    /** Start an instance's runner and resolve when it serves. */
    async start(spec: InstanceSpec): Promise<void> {
        // follow the calls of a handler
        if (spec.kind === "handler" && !this.#handlers.has(spec.instanceId)) {
            this.#handlers.set(spec.instanceId, { calls: 0, timer: undefined });
        }

        // spawn the runner or join a start in progress
        await this.#registry.start(spec, (identify, signal) => this.#spawn(spec, identify, signal));

        // start the idle time of a running handler
        if (spec.isStandby !== true) {
            this.#scheduleIdle(spec.instanceId);
        }
    }

    /** Report whether an instance's runner serves now. */
    isRunning(instanceId: Identifier<"instance">): boolean {
        return this.#registry.isRunning(instanceId);
    }

    /** Wait until a started instance's workload ends unasked. */
    exited(instanceId: Identifier<"instance">): Promise<InstanceExit> {
        return this.#registry.exited(instanceId);
    }

    /** Find the spec of the instance whose runner has a secret. */
    identify(secret: string): InstanceSpec | undefined {
        return this.#registry.identify(secret);
    }

    /** Stop an instance after any start in progress, draining its runner before killing it. */
    stop(instanceId: Identifier<"instance">): Promise<void> {
        // forget the calls and the idle timer of a handler
        this.#clearIdle(instanceId);
        this.#handlers.delete(instanceId);

        // drain the child after any start in progress, killing it once the drain runs out
        return this.#registry.stop(instanceId, (child) => child.stop());
    }

    /** Stop every instance, as the machine stops. */
    async close(): Promise<void> {
        const running = this.#registry.list().map((child) => child.spec.instanceId);
        await Promise.all(running.map((instanceId) => this.stop(instanceId)));
    }

    /** Forward a request below an instance's service to its runner, as its caller or anonymous. */
    async fetch(
        instanceId: Identifier<"instance">,
        path: string,
        request: Request,
        authentication: Authentication | undefined,
    ): Promise<Response> {
        return await this.#answer(instanceId, async () => {
            // forward the request at its path below the installation with the verified caller
            const child = await this.#registry.open(instanceId);
            const { secret } = child;
            const forwarded = WorkloadRequest.forward(
                RUNNER_ORIGIN,
                path,
                request,
                secret,
                authentication,
            );

            return await child.send(forwarded);
        });
    }

    /** Hand an instance a request the machine makes at a path below its origin. */
    async deliver(
        instanceId: Identifier<"instance">,
        path: string,
        request: Request,
    ): Promise<Response> {
        return await this.#answer(instanceId, async () => {
            // hand over the request at its path with the machine's secret
            const child = await this.#registry.open(instanceId);

            return await child.send(
                WorkloadRequest.forward(RUNNER_ORIGIN, path, request, child.secret),
            );
        });
    }

    /** Run a call, with a handler awake until the answer is sent. */
    async #answer(
        instanceId: Identifier<"instance">,
        run: () => Promise<Response>,
    ): Promise<Response> {
        // run the call of another instance directly
        const handler = this.#handlers.get(instanceId);
        if (handler === undefined) {
            return await run();
        }

        // count the call until the answer ends
        this.#clearIdle(instanceId);
        handler.calls += 1;
        const end = () => {
            handler.calls -= 1;
            this.#scheduleIdle(instanceId);
        };

        // end a failed call, and one without a body
        let response: Response;
        try {
            response = await run();
        } catch (error) {
            end();
            throw error;
        }
        if (response.body === null) {
            end();

            return response;
        }

        // end the call after the last chunk, a failure or a cancel, which the reader sees too
        const sent = new TransformStream<Uint8Array, Uint8Array>({}, undefined, {
            highWaterMark: 1,
        });
        void Pipe.to(response.body, sent.writable)
            .catch(() => undefined)
            .finally(end);

        return new Response(sent.readable, {
            status: response.status,
            statusText: response.statusText,
            headers: response.headers,
        });
    }

    /** Clear the idle timer of a handler. */
    #clearIdle(instanceId: Identifier<"instance">): void {
        const handler = this.#handlers.get(instanceId);
        if (handler?.timer !== undefined) {
            this.#environment.clock.clearTimeout(handler.timer);
            handler.timer = undefined;
        }
    }

    /** Return a handler without calls to standby after the idle time. */
    #scheduleIdle(instanceId: Identifier<"instance">): void {
        // leave another instance, and a handler during a call
        const handler = this.#handlers.get(instanceId);
        if (handler === undefined || handler.calls > 0) {
            return;
        }

        // restart the idle time, reporting a runner that fails to stop
        this.#clearIdle(instanceId);
        handler.timer = this.#environment.clock.setTimeout(() => {
            handler.timer = undefined;
            this.#registry
                .sleep(instanceId, (child) => child.stop())
                .catch((error: unknown) =>
                    this.#scope.captureException(error, { isEscaped: true }),
                );
        }, this.#handlerIdleMilliseconds);
    }

    /** Run an export of an image's root module once, sandboxed to the root, else in process. */
    async run(
        image: Digest,
        path: string,
        name: string,
        input: readonly JsonValue[],
        imports: Readonly<Record<string, RunImport>>,
    ): Promise<JsonValue> {
        // end the run with the export
        const run = new ExportRun(name, imports);
        try {
            return await this.#runWithin(run, image, path, input);
        } finally {
            await run.close();
        }
    }

    /** Run an export: a builtin's in this process, else as the machine isolates. */
    async #runWithin(
        run: ExportRun,
        image: Digest,
        path: string,
        input: readonly JsonValue[],
    ): Promise<JsonValue> {
        // read the image's root build
        const { name } = run;
        const build = await this.#packages.root(image);

        // call a builtin's export in this process's own instance, as importing it does
        const exported = Object.entries(await build.exports(BUN_RUNTIME)).find(
            ([, each]) => each.path === path,
        );
        const shared =
            exported === undefined
                ? undefined
                : ProcessRuntime.#shared(build.manifest.package.name, exported[0]);
        if (shared !== undefined && this.#program.shares(shared)) {
            const module = await this.#environment.scheduler.run(() =>
                this.#program.module(shared),
            );

            return await ProcessRuntime.#apply(module, shared, name, input, run);
        }

        // find the module in the image's tree
        const tree = await this.#tree(image);
        const directory = await this.#build(image);
        const module = join(directory, path);
        if (this.#isolation === "sandbox") {
            await this.#requireNoAddon(await this.#packages.image(image));
        }

        return this.#isolation === "sandbox"
            ? await this.#runSandboxed(
                  { build: directory, roots: await tree.roots(this.#environment.files) },
                  module,
                  name,
                  input,
                  run,
              )
            : await this.#runHosted(module, name, input, run);
    }

    /** Read the module specifier of a package's export, as the program shares it. */
    static #shared(name: string, specifier: string): string {
        return specifier === "." ? name : `${name}${specifier.slice(1)}`;
    }

    /** Check that a sandbox starts, on a Linux server alone. */
    async probe(signal: AbortSignal): Promise<void> {
        // skip the check on personal computers, non-sandboxed runtimes, and non-Linux hosts
        if (
            !this.#isPublicOnly ||
            this.#isolation !== "sandbox" ||
            this.#environment.host.os !== "linux"
        ) {
            return;
        }

        // sweep empty cgroup directories left behind by prior killed launchers
        await SandboxCgroup.pruneOrphans(this.#environment, this.#scope);

        // run one minimal expression through the same launcher apps use, stopping on abort
        const executable = this.#environment.process.executable;
        const temporary =
            await this.#environment.files.makeTemporaryDirectory("destack-sandbox-check-");
        try {
            await using sandbox = await this.#startSandbox({
                executable,
                arguments: ["--no-env-file", "--eval", "console.log('ok')"],
                directory: temporary,
                environment: { BUN_BE_BUN: "1" },
                read: [dirname(executable)],
                write: [],
                network: [],
                sockets: [],
                listening: "denied",
                isPublicOnly: true,
            });
            if (signal.aborted) {
                await sandbox.stop(0).catch(() => {});
                signal.throwIfAborted();
            }
            const stopOnAbort = () => {
                void sandbox.stop(0).catch(() => {});
            };
            signal.addEventListener("abort", stopOnAbort, { once: true });
            try {
                const [stdout, stderr, exit] = await Promise.all([
                    new Response(sandbox.stdout).text(),
                    new Response(sandbox.stderr).text(),
                    sandbox.exited,
                ]);
                signal.throwIfAborted();
                if (exit.code !== 0 || stdout.trim() !== "ok") {
                    const detail = stderr.trim() || `exit ${exit.code ?? exit.signal ?? "unknown"}`;
                    throw MachineError.of("SERVER_BROKEN", `sandbox check failed: ${detail}`);
                }
            } finally {
                signal.removeEventListener("abort", stopOnAbort);
            }
        } finally {
            await this.#environment.files.remove(temporary, { recursive: true, force: true });
        }
    }

    /** Call an export in a sandboxed process confined to the build, its closure and no network. */
    async #runSandboxed(
        layout: Pick<InstanceLayout, "build" | "roots">,
        module: string,
        name: string,
        input: readonly JsonValue[],
        run: ExportRun,
    ): Promise<JsonValue> {
        // start the run's program on Bun, reading the build and its closure alone
        const { process, clock } = this.#environment;
        const sandbox = await this.#startSandbox({
            executable: process.executable,
            arguments: ["--no-env-file", "--eval", RUN_PROGRAM],
            directory: layout.build,
            environment: { BUN_BE_BUN: "1" },
            read: [layout.build, ...layout.roots],
            write: [],
            network: [],
            sockets: [],
            listening: "denied",
            isPublicOnly: true,
        });

        // hand it the run, keeping its input open for the outcomes of its calls
        const writer = sandbox.stdin.getWriter();
        const write = async (value: unknown) => await writer.write(run.encode(value));
        await write({ module, name, input });

        // run its calls until it writes its result, killing it at the deadline or a limit
        const deadline = Deadline.request(this.#environment.telemetry.context.active(), clock);
        const kill = async () => {
            await sandbox
                .stop(0)
                .catch((error: unknown) =>
                    this.#scope.captureException(error, { isEscaped: true }),
                );
        };
        const end = () => void kill();
        run.signal.addEventListener("abort", end, { once: true });
        try {
            const [{ result, failures }, errors, exit] = await deadline.race(
                Promise.all([
                    ProcessRuntime.#converse(sandbox.stdout, run, write),
                    RequestBody.text(new Response(sandbox.stderr), "a sandboxed run's errors"),
                    sandbox.exited,
                ]),
                `run of '${name}' exceeded its deadline`,
            );

            // refuse one that ended early, by the limit it exceeds or by its exit
            run.signal.throwIfAborted();
            if (exit.code !== 0 || result === undefined) {
                this.#scope.log.warn("destack.run.failed", {
                    "destack.run.export": name,
                    "code.stacktrace": ProcessRuntime.#frames(errors, layout.build),
                });
                throw MachineError.of(
                    "RUNTIME_UNREACHABLE",
                    `could not run '${name}' of '${module}': exit ${exit.signal ?? exit.code} '${errors.trim()}'`,
                    failures.length === 0 ? {} : { cause: failures[0] },
                );
            }

            return result;
        } finally {
            run.signal.removeEventListener("abort", end);
            await kill();
        }
    }

    /** List the places in a build that an error passed, without its message. */
    static #frames(errors: string, build: string): string {
        return errors
            .split("\n")
            .filter((line) => FRAME.test(line))
            .map((line) => line.trim().replaceAll(`${build}/`, ""))
            .join("\n");
    }

    /** Run a sandboxed run's calls until its end, with its result and lost outcomes. */
    static async #converse(
        output: ReadableStream<Uint8Array>,
        run: ExportRun,
        write: (value: unknown) => Promise<void>,
    ): Promise<{ readonly result: JsonValue | undefined; readonly failures: unknown[] }> {
        // collect each line until it completes
        let line: string[] = [];
        let result: JsonValue | undefined;
        const failures: unknown[] = [];
        for await (const text of run.read(output)) {
            const [first = "", ...lines] = text.split("\n");
            line.push(first);
            for (const next of lines) {
                // take the result, else run the call beside those still open
                const said = ProcessRuntime.#lineOf(line.join(""), run);
                line = [next];
                if ("result" in said) {
                    ({ result } = said);
                } else {
                    void run
                        .call(said.call)
                        .then((outcome) => write({ id: said.id, outcome }))
                        // note an outcome it did not get, the cause of a run without a result
                        .catch((error: unknown) => failures.push(error));
                }
            }
        }

        return { result, failures };
    }

    /** Read a line of a sandboxed run, refusing what its code writes there itself. */
    static #lineOf(line: string, run: ExportRun): schema.Infer<typeof RunLine> {
        try {
            return RunLine.parse(JSON.parse(line));
        } catch (error) {
            throw MachineError.of(
                "MODULE_INVALID",
                `module of '${run.name}' is invalid: must not write to its standard output`,
                { cause: error },
            );
        }
    }

    /** Call an export in this process, as hosted runners run. */
    async #runHosted(
        module: string,
        name: string,
        input: readonly JsonValue[],
        run: ExportRun,
    ): Promise<JsonValue> {
        // import the module as an operation, then call the export
        const imported: unknown = await this.#environment.scheduler.run(() => import(module));

        return await ProcessRuntime.#apply(imported, module, name, input, run);
    }

    /** Call an imported module's export, refusing a module without the function. */
    static async #apply(
        imported: unknown,
        module: string,
        name: string,
        input: readonly JsonValue[],
        run: ExportRun,
    ): Promise<JsonValue> {
        // find the export
        const exported: unknown =
            typeof imported === "object" && imported !== null
                ? Reflect.get(imported, name)
                : undefined;
        if (typeof exported !== "function") {
            throw MachineError.of(
                "MODULE_INVALID",
                `module '${module}' is invalid: it must export '${name}' as a function`,
            );
        }

        // let it call the imports of its run
        const call = async (called: string, given: unknown) =>
            Answer.result(await run.call({ name: called, input: given }));

        return JsonValue.of((await Reflect.apply(exported, undefined, [...input, call])) ?? null);
    }

    /** Extract an instance's build, start its runner, and wait until it serves. */
    async #spawn(
        spec: InstanceSpec,
        identify: (secret: string) => void,
        signal: AbortSignal,
    ): Promise<Runner> {
        // find the build and describe its start
        const directories = await this.#directories(spec);
        const start = await this.#start(spec, directories.build);
        identify(start.secret);

        // run the runner in a sandboxed process reading its closure's roots, refusing an addon there, else in this process
        if (this.#isolation === "sandbox") {
            await this.#verifyNoAddon(spec.image);
        }

        return this.#isolation === "sandbox"
            ? this.#sandboxed(
                  spec,
                  {
                      ...directories,
                      roots: await (await this.#tree(spec.image)).roots(this.#environment.files),
                  },
                  start,
                  signal,
              )
            : this.#hosted(spec, directories, start, signal);
    }

    /** Start a runner in a sandboxed process confined to its build, resources and egress. */
    async #sandboxed(
        spec: InstanceSpec,
        directories: InstanceLayout,
        start: WorkloadStart,
        signal: AbortSignal,
    ): Promise<Runner> {
        // confine the runner to its build, its installation's directories, its resources and the egress
        const { files, process } = this.#environment;
        const runtime = await files.realPath(await files.runtimeDirectory());
        const options = new WorkloadSandbox({
            executable: process.executable,
            directories,
            runner: await InstanceSpec.path(spec),
            runtime,
            egress: this.#egress(spec.scope),
            environment: process.variables,
            which: (command) => process.which(command),
            isPublicOnly: this.#isPublicOnly,
            ...(this.#sandboxLimits === undefined ? {} : { sandboxLimits: this.#sandboxLimits }),
        }).options(spec);
        const sandbox = await this.#run(options, start, spec, signal);

        // send on its socket, and report an unasked exit and a sandbox failure as an exit
        const child: Runner = {
            spec,
            secret: start.secret,
            send: (request) => this.#environment.network.fetch(request, { unix: sandbox.socket }),
            stop: async () => {
                await sandbox.stop(STOP_TIMEOUT_MILLISECONDS);
            },
        };
        const removed = (exit: InstanceExit) => this.#exited(child, exit);
        void sandbox.exited
            .then(
                (exit) =>
                    removed(
                        exit.signal === null
                            ? { code: present(exit.code, "a runner's exit code or signal") }
                            : { signal: exit.signal },
                    ),
                (error: unknown) => removed({ failure: Failure.of(error) }),
            )
            .catch((error: unknown) => this.#scope.captureException(error, { isEscaped: true }));

        return child;
    }

    /** Start a runner in this process from its build's entry, on the runtime's environment. */
    async #hosted(
        spec: InstanceSpec,
        directories: Pick<InstanceLayout, "build">,
        start: WorkloadStart,
        signal: AbortSignal,
    ): Promise<Runner> {
        // link the builtins to this process's own, then import the entry's hosted workload as an operation
        const entry = join(directories.build, await InstanceSpec.path(spec));
        const { entrypoint } = InstanceSpec.entry(spec);
        const imports = await this.#imports(await this.#packages.image(spec.image), entrypoint);
        const module: unknown = await this.#environment.scheduler.run(async () => {
            await this.#program.link(imports);

            const imported: unknown = await import(entry);

            return imported;
        });
        const hosted = ProcessRuntime.#workload(module, entry);
        const runner = await hosted.start(
            this.#environment,
            this.#program,
            start,
            spec.build,
            (error) => this.#output(spec, `workload failed: ${String(error)}`),
            signal,
        );

        // send to it directly, and report its end as an exit
        const child: Runner = {
            spec,
            secret: start.secret,
            send: (request) => runner.fetch(request),
            stop: async () => {
                runner.shutdown();
                await runner.close();
            },
        };
        runner.signal.addEventListener(
            "abort",
            () => {
                // record a non-abort reason as a workload failure, else a clean exit
                const reason: unknown = runner.signal.reason;
                const exit: InstanceExit =
                    reason !== undefined && !Failure.isAbort(reason)
                        ? { failure: Failure.of(reason) }
                        : { code: 0 };
                void this.#exited(child, exit).catch((error: unknown) =>
                    this.#scope.captureException(error, { isEscaped: true }),
                );
            },
            { once: true },
        );

        return child;
    }

    /** Read the workload an entry module exports, refusing a module without one. */
    static #workload(module: unknown, entry: string): HostedWorkload {
        // take the module's workload export, refusing a module without a startable one
        const exported =
            typeof module === "object" && module !== null && WORKLOAD_EXPORT in module
                ? module[WORKLOAD_EXPORT]
                : undefined;
        if (!ProcessRuntime.#isWorkload(exported)) {
            throw MachineError.of(
                "RUNNER_BROKEN",
                `workload runner '${entry}' must export a workload`,
            );
        }

        return exported;
    }

    /** Decide whether a value is a workload this process can start. */
    static #isWorkload(value: unknown): value is HostedWorkload {
        return (
            typeof value === "object" &&
            value !== null &&
            "start" in value &&
            typeof value.start === "function"
        );
    }

    /** Start a sandboxed process through the one shared path that always applies cgroup limits. */
    #startSandbox(options: SandboxOptions): Promise<Sandbox> {
        const limits = options.limits ?? this.#sandboxLimits;

        return Sandbox.start(
            limits === undefined ? options : { ...options, limits },
            this.#environment,
        );
    }

    /** Start a runner's sandbox with its input and wait until it serves on its socket. */
    async #run(
        options: SandboxOptions,
        start: WorkloadStart,
        spec: InstanceSpec,
        signal: AbortSignal,
    ): Promise<Sandbox> {
        // start the sandbox, write the start to its input and record what it reports
        const sandbox = await this.#startSandbox(options);
        void this.#capture(spec, sandbox.stderr).catch((error: unknown) =>
            this.#scope.captureException(error, { isEscaped: true }),
        );
        const input = sandbox.stdin.getWriter();
        await input.write(new TextEncoder().encode(`${JSON.stringify(start)}\n`));
        input.releaseLock();
        await ProcessRuntime.#serving(sandbox, this.#environment, signal);

        return sandbox;
    }

    /** Find an instance's build, and create its installation's data and cache directories. */
    async #directories(spec: InstanceSpec): Promise<Omit<InstanceLayout, "roots">> {
        // find the build and the installation's directories
        const build = await this.#build(spec.image);
        const { files } = this.#environment;
        await files.mkdir(this.#directory, { recursive: true });
        const root = await files.realPath(this.#directory);
        const data = join(root, spec.installationId, "data");
        const cache = join(root, spec.installationId, "cache");

        // create the installation's directories
        for (const directory of [data, cache]) {
            await files.mkdir(directory, { recursive: true });
        }

        return { build, data, cache };
    }

    /** Lay out an image's tree once, shared by its instances and calls. */
    #tree(digest: Digest): Promise<BuildTree> {
        // share each image's tree
        const known = this.#trees.get(digest);
        if (known !== undefined) {
            return known;
        }
        const tree = this.#layOut(digest);
        this.#trees.set(digest, tree);
        tree.catch(() => this.#trees.delete(digest));

        return tree;
    }

    /** Lay out an image's tree in the store. */
    async #layOut(digest: Digest): Promise<BuildTree> {
        return await this.#packages.tree(await this.#packages.image(digest), BUN_RUNTIME);
    }

    /** Find the directory of an image's root build. */
    async #build(digest: Digest): Promise<string> {
        // refuse a release without a Bun output
        const image = await this.#packages.image(digest);
        const root = await this.#packages.contents(image.root);
        const { name, version } = BuildManifest.package(root.manifest);
        const isRunning = Object.values(root.manifest.outputs).some(
            (each) => each.runtime === BUN_RUNTIME,
        );
        if (!isRunning) {
            throw MachineError.of(
                "RELEASE_INVALID",
                `release '${name}@${version}' is invalid: missing ${BUN_RUNTIME} output`,
            );
        }

        // find the root build's directory in the tree
        const tree = await this.#tree(digest);

        return present(tree.directories[name], `the directory of ${name}`);
    }

    /** Check an image for native addons once per digest, clearing a failed check. */
    #verifyNoAddon(digest: Digest): Promise<void> {
        // reuse an active or settled check for this image digest
        const known = this.#addons.get(digest);
        if (known !== undefined) {
            return known;
        }
        const checking = this.#packages
            .image(digest)
            .then((image) => this.#requireNoAddon(image))
            .catch((error: unknown) => {
                this.#addons.delete(digest);
                throw error;
            });
        this.#addons.set(digest, checking);

        return checking;
    }

    /** Refuse an image whose builds Bun loads run a native addon. */
    async #requireNoAddon(image: BuildImage): Promise<void> {
        // open the image's builds in one batch and scan its run files in parallel
        const readers = await this.#packages.readers(BuildImage.builds(image), [
            "outputs",
            "exports",
        ]);
        const read = (needed: Digest): Promise<BuildReader> =>
            Promise.resolve(present(readers.get(needed), `build '${needed}'`));
        const loaded = await BuildImage.loads(image, BUN_RUNTIME, read);
        const found = await Promise.all(
            [...loaded].map(async (build) => {
                const reader = await read(build);
                const addon = (await reader.runFiles([BUN_RUNTIME])).find((file) =>
                    PackageFile.isAddon(file.path),
                );

                return addon === undefined ? undefined : { build, reader, addon };
            }),
        );
        const rejected = found.find((entry) => entry !== undefined);
        if (rejected === undefined) {
            return;
        }

        // follow the links back from the addon's build to the first Destack package
        const { build, reader, addon } = rejected;
        const { name, version } = reader.manifest.package;
        const chain: string[] = [];
        let linked = build;
        for (;;) {
            const target = linked;
            const linker = [...loaded].find((each) =>
                Object.values(BuildImage.links(image, each)).includes(target),
            );
            if (linker === undefined) {
                break;
            }
            const { manifest } = await read(linker);
            chain.push(`${manifest.package.name}@${manifest.package.version}`);
            if (BuildManifest.isPackage(manifest)) {
                break;
            }
            linked = linker;
        }

        // refuse the release's own addon
        if (chain.length === 0) {
            throw MachineError.of(
                "RELEASE_INVALID",
                `release '${name}@${version}' is invalid: runs the native addon '${addon.path}', which only host packages may`,
            );
        }
        // refuse a dependency's addon, listing the links to it
        else {
            throw MachineError.of(
                "RELEASE_INVALID",
                `release '${name}@${version}' is invalid: runs the native addon '${addon.path}', which only host packages may, linked through '${chain.join("' <- '")}'`,
            );
        }
    }

    /** Describe a runner's start with a fresh secret. */
    async #start(spec: InstanceSpec, directory: string): Promise<WorkloadStart> {
        return InstanceSpec.start(spec, {
            egress: this.#egress(spec.scope),
            url: await this.#url(spec.scope, spec.installationId),
            universe: await this.#universe(),
            telemetry: this.#workloadTelemetry,
            identity: await this.#identity(spec.scope),
            random: this.#environment.random,
            development: InstanceSpec.development(spec, directory),
        });
    }

    /** Wait until a started runner serves, killing a runner that exits or stays silent. */
    static async #serving(
        sandbox: Sandbox,
        environment: Pick<Environment, "clock" | "scheduler">,
        signal: AbortSignal,
    ): Promise<void> {
        try {
            // wait for the ready line until a stop aborts the start
            const ready = ProcessRuntime.#ready(sandbox.stdout, environment);
            ready.catch(() => undefined);
            await abortable(ready, signal);
        } catch (error) {
            // kill the runner
            const stopped = await sandbox.stop(0).then(
                () => undefined,
                (failure: unknown) => failure,
            );
            throw stopped === undefined
                ? error
                : new AggregateError([error, stopped], "a runner did not start, then did not stop");
        }
    }

    /** Record an exited runner's exit unless asked for. */
    async #exited(child: Runner, exit: InstanceExit): Promise<void> {
        // wait for the start recording the child, then forget a child still recorded
        await this.#registry.settle(child.spec.instanceId);
        this.#registry.forget(child, exit);
    }

    /** Record each line a runner writes to standard error until the stream ends. */
    async #capture(spec: InstanceSpec, stream: AsyncIterable<Uint8Array>): Promise<void> {
        // record each complete line and buffer the partial rest
        const decoder = new TextDecoder();
        let rest = "";
        for await (const chunk of stream) {
            const text = rest + decoder.decode(chunk, { stream: true });
            const end = text.lastIndexOf("\n");
            const lines = end === -1 ? [] : text.slice(0, end).split("\n");
            rest = text.slice(end + 1);
            for (const line of lines) {
                this.#output(spec, line);
            }
        }

        // record a last line without a line break
        if (rest !== "") {
            this.#output(spec, rest);
        }
    }

    /** Read a runner's first output line once it serves, discarding what it writes after. */
    static async #ready(
        stdout: ReadableStream<Uint8Array>,
        environment: Pick<Environment, "clock" | "scheduler">,
    ): Promise<void> {
        // read the first line as an operation until it ends, the process exits or the timeout passes
        const timer = new AbortController();
        const deadline = environment.clock
            .sleep(START_TIMEOUT_MILLISECONDS, timer.signal)
            .then(() => undefined)
            .catch(() => undefined);
        try {
            const first = await Promise.race([
                environment.scheduler.run(() => ProcessRuntime.#firstLine(stdout), {
                    isLong: true,
                }),
                deadline,
            ]);
            if (first === undefined) {
                throw MachineError.of(
                    "RUNNER_UNAVAILABLE",
                    "the workload runner is unavailable: did not start serving",
                );
            }

            WorkloadRequest.requireReady(JSON.parse(first));
        } finally {
            timer.abort();
        }
    }

    /** Read the first line of a stream, absent once it ends without one, then discard the rest. */
    static async #firstLine(stdout: ReadableStream<Uint8Array>): Promise<string | undefined> {
        // read chunks until one ends the first line
        const reader = stdout.getReader();
        const decoder = new TextDecoder();
        let text = "";
        let line: string | undefined;
        for (let read = await reader.read(); !read.done; read = await reader.read()) {
            text += decoder.decode(read.value, { stream: true });
            const end = text.indexOf("\n");
            if (end !== -1) {
                line = text.slice(0, end);
                break;
            }
        }

        // discard what it writes after, so its writes never block on a full pipe
        reader.releaseLock();
        void Pipe.to(stdout, new WritableStream()).catch(() => undefined);

        return line;
    }
}
