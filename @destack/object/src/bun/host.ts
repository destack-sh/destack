import type { ResourceDeclaration } from "@destack/resource";
import { present } from "@destack/schema";
import { runWorkload, startWorkload } from "./bun.ts";
import type {
    EphemeralHost,
    WorkloadRunnerOptions,
    Workload,
    WorkloadRunner,
    WorkloadStart,
} from "../workload/index.ts";
import type { BuildReader } from "@destack/package/manifest";
import { bunSqliteConnector, connectBunSqlite } from "@destack/db/bun";
import {
    Deadline,
    type Environment,
    HttpTransport,
    SERVER_SOCKET_VARIABLE,
} from "@destack/environment";
import { DevelopmentPath, OriginPath } from "@destack/package";
import { ModuleRunner, Program } from "@destack/package/bun";
import { Egress } from "../declare/egress.ts";
import { ObjectError } from "../error/error.ts";
import { WORKLOAD_EXPORT } from "../workload/index.ts";
import { LineExporter } from "@destack/environment/line";
import { ObjectConnection } from "../client/index.ts";
import { BunEnvironment } from "@destack/environment/bun";
import { TelemetryScope } from "@destack/telemetry";

/** A workload a Bun build hosts with its package's resources, as a process or in this one. */
export class BunWorkload {
    /** The workload. */
    readonly workload: Workload;
    /** The package's resources, by name. */
    readonly resources: Readonly<Record<string, ResourceDeclaration<unknown>>>;

    /** Host a workload with its package's resources. */
    constructor(
        workload: Workload,
        resources: Readonly<Record<string, ResourceDeclaration<unknown>>>,
    ) {
        this.workload = workload;
        this.resources = resources;
    }

    /** Build the workload's runner in an environment: SQLite files, ephemeral objects in memory. */
    runner(environment: Environment): WorkloadRunnerOptions {
        // store ephemeral objects in a memory database on the environment's clock
        const ephemeral: EphemeralHost = {
            open: (tables) => connectBunSqlite(":memory:", tables, { environment }),
        };

        return {
            workload: this.workload,
            resources: this.resources,
            environment,
            // reach the machine over one connection per URL and secret
            remote: ObjectConnection.pool(environment),
            // print the workload's records to the process's standard error, as its variables ask
            log: new LineExporter(
                (line) => BunEnvironment.system.process.stderr.writeSync(line),
                LineExporter.options(BunEnvironment.system.process.variables),
            ),
            connectors: { [bunSqliteConnector.code]: bunSqliteConnector },
            ephemeral,
        };
    }

    /** Start the workload in this process from its host's start, loading it live in development. */
    async start(
        environment: Environment<"process">,
        program: Program,
        start: WorkloadStart,
        build: BuildReader,
        report: (error: unknown) => void,
        signal?: AbortSignal,
    ): Promise<
        Pick<WorkloadRunner, "fetch" | "signal" | "shutdown" | "close" | typeof Symbol.asyncDispose>
    > {
        // run this build's workload outside development
        const { development } = start;
        if (development === null) {
            const options = {
                ...this.runner(environment),
                environment,
                ...(signal === undefined ? {} : { signal }),
            };

            return await startWorkload(options, start, build, report);
        }

        // end every request once the workload stops or its start aborts
        const stopped = new AbortController();
        const ended =
            signal === undefined ? stopped.signal : AbortSignal.any([stopped.signal, signal]);
        let isSwapping = false;

        // load the workload from its development server, starting each fresh copy as built
        const base = Egress.beside(start.egress, `${OriginPath.development}/`);
        const headers = { authorization: `Bearer ${start.secret}` };
        const send = (path: string, options: RequestInit) => {
            // wait for a starting development server until the deadline
            const { clock } = environment;
            const deadline = Deadline.request(environment.telemetry.context.active(), clock);
            const sent =
                options.signal === null || options.signal === undefined
                    ? ended
                    : AbortSignal.any([options.signal, ended]);
            const request = () =>
                environment.network.fetch(
                    new Request(`${base}${path}`, { ...options, headers, signal: sent }),
                );

            return HttpTransport.wait(request, clock, deadline.at, sent);
        };
        const modules = new ModuleRunner(
            send,
            development.environment,
            program,
            development.directory,
            environment.clock,
        );
        const entry = `${DevelopmentPath.entry}${development.entrypoint}`;
        const load = async () => {
            // start the copy, ending once a workload ends outside a swap
            const hosted = BunWorkload.#of(await modules.import(entry), entry);
            const built = { ...start, development: null };
            const copy = await hosted.start(environment, program, built, build, report, signal);
            copy.signal.addEventListener("abort", () => isSwapping || stopped.abort(), {
                once: true,
            });

            return copy;
        };

        // swap in a fresh workload at each update, a broken one answering requests until the next
        const scope = TelemetryScope.of(import.meta.destack.package, environment.telemetry);
        let current: ReturnType<typeof load> | undefined;
        const loaded = Promise.withResolvers<void>();
        const swap = async () => {
            // read the copy to drain, none before the first load
            const previous = await current?.catch(() => undefined);
            current = (async () => {
                // drain the previous workload, then load the modules anew
                isSwapping = true;
                try {
                    previous?.shutdown();
                    await scope.span("destack.workload.swap.close", {}, async () => {
                        await previous?.close();
                    });
                    modules.clear();

                    return await scope.span("destack.workload.swap.load", {}, load);
                } finally {
                    isSwapping = false;
                }
            })();

            // report a broken copy, which answers its failure
            await current.catch(report);
            loaded.resolve();
        };

        // follow the modules until they end, failing the start when following fails first
        const following = modules.follow(ended, swap);
        await Promise.race([loaded.promise, following]);
        void following.catch((error: unknown) => {
            // end the workload on following refused for good, unless it stopped
            if (!stopped.signal.aborted) {
                report(error);
                stopped.abort(error);
            }
        });
        const running = () => present(current, "the workload's first copy");
        const runner: Pick<
            WorkloadRunner,
            "fetch" | "signal" | "shutdown" | "close" | typeof Symbol.asyncDispose
        > = {
            fetch: async (request) => await (await running()).fetch(request),
            signal: stopped.signal,
            shutdown: () => {
                stopped.abort();
                void running().then(
                    (copy) => copy.shutdown(),
                    () => undefined,
                );
            },
            close: async () => await (await running().catch(() => undefined))?.close(),
            [Symbol.asyncDispose]: async () => {
                // stop following, then drain the current workload unless it broke
                stopped.abort();
                const copy = await running().catch(() => undefined);
                copy?.shutdown();
                await copy?.close();
            },
        };

        // refuse a start stopped while it loaded, draining a copy it loaded
        if (signal?.aborted === true) {
            await runner[Symbol.asyncDispose]();
            signal.throwIfAborted();
        }

        return runner;
    }

    /** Read the workload a development entry exports, as a fresh copy of this module hosts it. */
    static #of(module: Readonly<Record<string, unknown>>, entry: string): BunWorkload {
        // refuse an entry exporting no workload
        const hosted = module[WORKLOAD_EXPORT];
        if (!BunWorkload.#is(hosted)) {
            throw ObjectError.of(
                "WORKLOAD_BROKEN",
                `workload entry '${entry}' is broken: it must export a workload`,
            );
        }

        return hosted;
    }

    /** Report whether a value is a workload by its shape, as a fresh copy's class is another. */
    static #is(value: unknown): value is BunWorkload {
        return (
            typeof value === "object" &&
            value !== null &&
            "start" in value &&
            typeof value.start === "function"
        );
    }

    /** Run the workload as the process its machine starts, until it drains. */
    async run(): Promise<void> {
        // serve on the socket its sandbox gives, reading its start from standard input, sharing no package
        const environment = BunEnvironment.system;
        const { process: host } = environment;
        const program = Program.resolving(new Map(), host.loader);
        const socket = present(
            host.variables[SERVER_SOCKET_VARIABLE],
            "the socket the sandbox gives the runner",
        );
        await runWorkload(
            environment,
            (start, build, report) => this.start(environment, program, start, build, report),
            console[Symbol.asyncIterator](),
            async (answer) => {
                await host.stdout.write(`${JSON.stringify(answer)}\n`);
            },
            socket,
        );

        // exit once the workload drains
        host.exit(0);
    }
}

/** Host a workload in a Bun build with its package's resources, as its build's entry exports it. */
export function hostWorkload(
    workload: Workload,
    resources: Readonly<Record<string, ResourceDeclaration<unknown>>>,
): BunWorkload {
    return new BunWorkload(workload, resources);
}
