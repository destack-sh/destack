import {
    type Environment,
    Forwarded,
    HostAddress,
    type Listener,
    type Server,
} from "@destack/environment";
import { ObjectError } from "../error/error.ts";
import type { BunWorkload } from "./host.ts";
import type { HibernationHost } from "../workload/socket.ts";

import { observeProcess, startTelemetry } from "@destack/telemetry/bun";
import type { Telemetry, TelemetryOptions } from "@destack/telemetry/sdk";

import {
    type WorkloadRunnerOptions,
    type WorkloadReady,
    WorkloadRunner,
    WorkloadStart,
} from "../workload/index.ts";

import type {} from "@destack/package/import-meta";
import { BuildListCache, BuildReader } from "@destack/package/manifest";

/** A request handler served on a network interface's port or on a Unix socket. */
export type BunEndpoint = (
    | {
          /** The network interface. */
          readonly hostname: string;
          /** The port, or zero for an ephemeral one. */
          readonly port: number;
      }
    | {
          /** The Unix socket's path. */
          readonly unix: string;
      }
) & {
    /** Handle one request. */
    readonly fetch: (request: Request) => Response | Promise<Response>;
    /** The WebSockets the endpoint hibernates for instances. */
    readonly hibernation?: HibernationHost;
    /** The seconds a request may idle, the runtime's default when absent. */
    readonly idleTimeout?: number;
};

/** The endpoints and lifecycle of one process. */
export interface BunProcessOptions {
    /** The endpoints to listen on. */
    readonly endpoints: readonly BunEndpoint[];
    /** The process's environment: the server it listens with and the signals it stops on. */
    readonly environment: Environment<"files" | "process" | "server">;
    /** The signal aborted on shutdown. */
    readonly signal: AbortSignal;
    /** Request shutdown. */
    readonly shutdown: () => void;
    /** Drain requests and release the runtime. */
    readonly close: () => Promise<void>;
    /** Publish the listener addresses, in endpoint order. */
    readonly ready?: (addresses: readonly URL[]) => Promise<void>;
    /** Settle once the host is gone, such as at the end of a pipe it holds, shutting down. */
    readonly lifeline?: Promise<void>;
}

/** Serve each endpoint until shutdown and drain it on close. */
export async function serveProcess(options: BunProcessOptions): Promise<void> {
    // shut down on process signals
    const listeners: Pick<Listener, "url" | "stop">[] = [];
    const stopped = Promise.withResolvers<void>();
    const stop = () => stopped.resolve();
    const shutdown = () => options.shutdown();
    options.signal.addEventListener("abort", stop, { once: true });
    const { process: host, server } = options.environment;
    using signals = new DisposableStack();
    signals.use(host.on("SIGINT", shutdown));
    signals.use(host.on("SIGTERM", shutdown));

    // shut down once a forking parent disconnects or the lifeline settles, as each does when the host dies
    void host.parent?.disconnected.then(shutdown);
    void options.lifeline?.then(shutdown, shutdown);
    try {
        // open every listener, on its socket or its interface's port
        for (const endpoint of options.endpoints) {
            listeners.push(listen(server, endpoint));
        }
        await options.ready?.(listeners.map((listener) => listener.url));
        if (!options.signal.aborted) {
            await stopped.promise;
        }
    } finally {
        // drain requests and close
        try {
            await options.close();
        } finally {
            try {
                await Promise.all(listeners.map((listener) => listener.stop(true)));
            } finally {
                options.signal.removeEventListener("abort", stop);
            }
        }
    }
}

/** Listen on an endpoint's socket or port, hibernating the WebSockets its answers accept. */
function listen(server: Server, endpoint: BunEndpoint): Pick<Listener, "url" | "stop"> {
    // answer each request plainly on an endpoint without sockets
    const { hibernation } = endpoint;
    const idle = endpoint.idleTimeout === undefined ? {} : { idleTimeout: endpoint.idleTimeout };
    const address =
        "unix" in endpoint
            ? { unix: endpoint.unix }
            : { hostname: endpoint.hostname, port: endpoint.port, ...idle };
    if (hibernation === undefined) {
        return server.http({
            ...address,
            fetch: (request, peer) => endpoint.fetch(received(request, peer)),
        });
    }

    // keep the WebSockets the instances accept
    const listening = hibernation.listen(async (request) => endpoint.fetch(request));

    return server.http({
        ...address,
        fetch: (request, peer) => listening.fetch(received(request, peer)),
        websocket: listening.websocket,
    });
}

/** Run a workload as a host's first input line starts it, until shutdown. */
export async function runWorkload(
    environment: Environment<"files" | "process" | "server">,
    starting: (
        start: WorkloadStart,
        build: BuildReader,
        report: (error: unknown) => void,
    ) => ReturnType<BunWorkload["start"]>,
    lines: AsyncIterator<string>,
    ready: (ready: WorkloadReady) => Promise<void>,
    socket: string,
): Promise<void> {
    // read the host's start
    const first = await lines.next();
    if (first.done === true) {
        throw ObjectError.of("START_REQUIRED", "host start message is required");
    }
    const start = WorkloadStart.parse(JSON.parse(first.value));

    // start the workload of the build its host wrote into the working directory
    const { process: host } = environment;
    const build = await BuildReader.openDirectory(
        host.workingDirectory,
        environment.files,
        environment.crypto,
        new BuildListCache(),
    );
    await using workload = await starting(start, build, (error) =>
        host.stderr.writeSync(`workload failed: ${String(error)}\n`),
    );

    // serve the workload on the socket only its host can open
    await serveProcess({
        endpoints: [{ unix: socket, fetch: (request) => workload.fetch(request) }],
        environment,
        signal: workload.signal,
        shutdown: () => workload.shutdown(),
        close: () => workload.close(),
        ready: () => ready({}),
        lifeline: skipToEnd(lines),
    });
}

/** Read lines until their stream ends, as a workload's host holds its input open until it dies. */
async function skipToEnd(lines: AsyncIterator<string>): Promise<void> {
    let line = await lines.next();
    while (line.done !== true) {
        line = await lines.next();
    }
}

/** Start a build's workload from its host's start, exporting its telemetry to the host. */
export function startWorkload(
    runner: WorkloadRunnerOptions & { readonly environment: Environment<"process"> },
    start: WorkloadStart,
    build: BuildReader,
    report: (error: unknown) => void,
): Promise<WorkloadRunner> {
    return WorkloadRunner.start(
        runner,
        start,
        build,
        (options) => startRunnerTelemetry(options, runner.environment),
        report,
    );
}

/** Start a runner's telemetry, reporting the runner process's CPU time to its host. */
async function startRunnerTelemetry(
    options: TelemetryOptions,
    environment: Environment<"process">,
): Promise<Telemetry> {
    // start the telemetry and observe the process's CPU time
    const telemetry = await startTelemetry(options, environment);
    observeProcess(telemetry, options, environment);

    return telemetry;
}

/** Take a request as the front door receives it, trusting peers on this computer alone. */
function received(request: Request, peer: string | undefined): Request {
    return Forwarded.receive(request, peer, (trusted) => HostAddress.isLoopback(trusted));
}
