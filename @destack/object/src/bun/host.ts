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
import { type Environment, SERVER_SOCKET_VARIABLE } from "@destack/environment";
import { DevelopmentPath, OriginPath } from "@destack/package";
import { ModuleRunner, Program } from "@destack/package/bun";
import { Egress } from "../declare/egress.ts";
import { ObjectError } from "../error/error.ts";
import { WORKLOAD_EXPORT } from "../workload/index.ts";
import { LineExporter } from "@destack/environment/line";
import { ObjectConnection, STARTING_WAIT_MILLISECONDS } from "../client/index.ts";
import { RetryAfter } from "../error/detail.ts";
import { BunEnvironment } from "@destack/environment/bun";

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

        // load the workload from its development server, starting each fresh copy as built
        const base = Egress.beside(start.egress, `${OriginPath.development}/`);
        const headers = { authorization: `Bearer ${start.secret}` };
        const send = (path: string, options: RequestInit) => {
            // wait for a development server still starting, as a package client waits
            const { clock } = environment;
            const deadline = clock.now() + STARTING_WAIT_MILLISECONDS;
            const request = () =>
                environment.network.fetch(new Request(`${base}${path}`, { ...options, headers }));

            return RetryAfter.wait(request, clock, deadline, options.signal ?? undefined);
        };
        const modules = new ModuleRunner(
            send,
            development.environment,
            program,
            development.directory,
        );
        const entry = `${DevelopmentPath.entry}${development.entrypoint}`;
        const stopped = new AbortController();
        let isSwapping = false;
        const load = async () => {
            // start the copy, ending once a workload ends outside a swap
            const hosted = BunWorkload.#of(await modules.import(entry), entry);
            const built = { ...start, development: null };
            const running = await hosted.start(environment, program, built, build, report, signal);
            running.signal.addEventListener("abort", () => isSwapping || stopped.abort(), {
                once: true,
            });

            return running;
        };
        let current = load();
        await current;

        // swap in a fresh workload at each update, a broken one answering requests until the next
        const swap = async () => {
            const previous = await current.catch(() => undefined);
            current = (async () => {
                // drain the previous workload, then load the modules anew
                isSwapping = true;
                try {
                    previous?.shutdown();
                    await previous?.close();
                    modules.clear();

                    return await load();
                } finally {
                    isSwapping = false;
                }
            })();
            await current.catch(report);
        };
        void modules.follow(stopped.signal, swap).catch((error: unknown) => {
            // report a failure unless the workload stopped
            if (!stopped.signal.aborted) {
                report(error);
            }
        });

        return {
            fetch: async (request) => await (await current).fetch(request),
            signal: stopped.signal,
            shutdown: () => {
                stopped.abort();
                void current.then(
                    (running) => running.shutdown(),
                    () => undefined,
                );
            },
            close: async () => await (await current.catch(() => undefined))?.close(),
            [Symbol.asyncDispose]: async () => {
                // stop following, then drain the current workload unless it broke
                stopped.abort();
                const running = await current.catch(() => undefined);
                running?.shutdown();
                await running?.close();
            },
        };
    }

    /** Read the workload a development entry exports, as a fresh copy of this module hosts it. */
    static #of(module: Readonly<Record<string, unknown>>, entry: string): BunWorkload {
        // refuse an entry exporting no workload
        const hosted = module[WORKLOAD_EXPORT];
        if (!BunWorkload.#is(hosted)) {
            throw ObjectError.of(
                "WORKLOAD_BROKEN",
                `workload entry '${entry}' is broken: it exports no workload`,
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
            async (ready) => {
                await host.stdout.write(`${JSON.stringify(ready)}\n`);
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
