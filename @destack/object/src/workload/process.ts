import {
    type Environment,
    Forwarded,
    HostAddress,
    type Listener,
    type Server,
    type ServerTls,
} from "@destack/environment";
import { Failure } from "@destack/error";
import { ObjectError } from "../error/error.ts";
import type { ProcessWorkload } from "./host.ts";
import type { SocketHost } from "./socket.ts";

import { observeProcess, startTelemetry } from "@destack/telemetry/bun";
import type { Telemetry, TelemetryOptions } from "@destack/telemetry/sdk";

import { type WorkloadRunnerOptions, WorkloadRunner } from "./runner.ts";
import { type WorkloadReady, WorkloadRefusal, WorkloadStart, WORKLOAD_FORMAT } from "./start.ts";

import { BuildFileCache, BuildReader } from "@destack/package/manifest";

/** A request handler served on a network interface's port or on a Unix socket. */
export type ProcessEndpoint = (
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
    /** The WebSockets the endpoint keeps for instances. */
    readonly sockets?: SocketHost;
    /** Optional TLS certificate, key and client CA for HTTPS/mTLS termination. */
    readonly tls?: ServerTls;
    /** Ignore proxy forwarding headers on this endpoint, using the socket peer directly. */
    readonly isDirect?: boolean;
};

/** The endpoints and lifecycle of one process. */
export interface ProcessOptions {
    /** The endpoints to listen on. */
    readonly endpoints: readonly ProcessEndpoint[];
    /** The process's environment: the server it listens with and the signals it stops on. */
    readonly environment: Environment<"files" | "process" | "server">;
    /** Signal aborted on shutdown. */
    readonly signal?: AbortSignal;
    /** Request shutdown; when omitted, `serveProcess` manages its own shutdown controller. */
    readonly shutdown?: () => void;
    /** Drain requests and release the runtime. */
    readonly close: () => Promise<void>;
    /** Publish the listener addresses, in endpoint order. */
    readonly ready?: (addresses: readonly URL[]) => Promise<void>;
}

/** Serve each endpoint until shutdown and drain it on close. */
export async function serveProcess(options: ProcessOptions): Promise<void> {
    // link external signal and OS signals into one stop signal
    const listeners: Pick<Listener, "url" | "stop">[] = [];
    const stopped = Promise.withResolvers<void>();
    const internal = options.shutdown === undefined ? new AbortController() : undefined;
    const activeSignal = internal?.signal ?? options.signal;
    const stop = () => stopped.resolve();
    const shutdown = options.shutdown ?? (() => internal?.abort());
    const forward = () => internal?.abort();
    if (internal !== undefined && options.signal !== undefined) {
        if (options.signal.aborted) {
            internal.abort();
        } else {
            options.signal.addEventListener("abort", forward, { once: true });
        }
    }
    activeSignal?.addEventListener("abort", stop, { once: true });
    const { process: host, server } = options.environment;
    using signals = new DisposableStack();
    signals.use(host.on("SIGINT", shutdown));
    signals.use(host.on("SIGTERM", shutdown));

    // shut down once a parent that forked the process disconnects, as it does when it dies
    host.parent?.disconnected.then(shutdown).catch(reportError);
    try {
        // open every listener, on its socket or its interface's port
        for (const endpoint of options.endpoints) {
            listeners.push(listen(server, endpoint));
        }
        await options.ready?.(listeners.map((listener) => listener.url));
        if (activeSignal?.aborted !== true) {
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
                // leave the parent's channel so the process exits
                activeSignal?.removeEventListener("abort", stop);
                options.signal?.removeEventListener("abort", forward);
                host.parent?.disconnect();
            }
        }
    }
}

/** Choose how an endpoint classifies a socket peer for proxy forwarding headers. */
export function endpointProxy(
    endpoint: Pick<ProcessEndpoint, "tls" | "isDirect">,
): (peer: string) => "cloudflare" | "proxy" | undefined {
    // ignore proxy forwarding headers on a direct endpoint
    if (endpoint.isDirect === true) {
        return () => undefined;
    }

    // trust Cloudflare headers from non-loopback peers only with a client CA, and loopback proxies
    const hasCa = endpoint.tls?.ca !== undefined;

    return (peer: string) => {
        // trust Cloudflare headers from authenticated non-loopback peers
        if (hasCa && !HostAddress.isLoopback(peer)) {
            return "cloudflare";
        }
        // trust standard proxy headers from loopback
        else if (HostAddress.isLoopback(peer)) {
            return "proxy";
        }
        // ignore proxy headers from all other peers
        else {
            return undefined;
        }
    };
}

/** Listen on an endpoint's socket or port, keeping the WebSockets its answers accept. */
function listen(server: Server, endpoint: ProcessEndpoint): Pick<Listener, "url" | "stop"> {
    // classify the endpoint's proxy peers once, then open its HTTP or WebSocket listener
    const { sockets } = endpoint;
    const proxy = endpointProxy(endpoint);
    const tls = endpoint.tls === undefined ? {} : { tls: endpoint.tls };
    const address =
        "unix" in endpoint
            ? { unix: endpoint.unix }
            : { hostname: endpoint.hostname, port: endpoint.port, ...tls };
    if (sockets === undefined) {
        return server.http({
            ...address,
            fetch: (request, peer) => endpoint.fetch(Forwarded.receive(request, peer, proxy)),
        });
    }

    // keep the WebSockets the instances accept
    const listening = sockets.listen(async (request) => endpoint.fetch(request));

    return server.http({
        ...address,
        fetch: (request, peer) => listening.fetch(Forwarded.receive(request, peer, proxy)),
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
    ) => ReturnType<ProcessWorkload["start"]>,
    lines: AsyncIterator<string>,
    answer: (answer: WorkloadReady | WorkloadRefusal) => Promise<void>,
    socket: string,
): Promise<void> {
    // read the host's start
    const first = await lines.next();
    if (first.done === true) {
        throw ObjectError.of("START_REQUIRED", "host start message is required");
    }
    const read = WorkloadStart.safeParse(JSON.parse(first.value));

    // answer a start in a format the runner does not read with its refusal, and run nothing
    const refusal = read.success ? undefined : WorkloadRefusal.of(read.error, ["format"]);
    if (refusal !== undefined) {
        await answer(refusal);

        return;
    } else if (!read.success) {
        throw read.error;
    }
    const start = read.data;

    // start the workload of the build its host wrote into the working directory
    const { process: host } = environment;
    const build = await BuildReader.openDirectory(
        host.workingDirectory,
        environment.files,
        environment.crypto,
        new BuildFileCache(),
    );
    await using workload = await starting(start, build, (error) => {
        const causes = Failure.causes(error);
        const detail =
            causes.length === 0
                ? Failure.message(error)
                : causes.map((cause) => `${cause.name}: ${Failure.message(cause)}`).join(": ");
        host.stderr.writeSync(`workload failed: ${detail}\n`);
    });

    // shut down once the host closes the input
    const shutdown = () => workload.shutdown();
    void skipToEnd(lines).then(shutdown, shutdown);

    // serve the workload on the socket only its host can open
    await serveProcess({
        endpoints: [{ unix: socket, fetch: (request) => workload.fetch(request) }],
        environment,
        signal: workload.signal,
        shutdown,
        close: () => workload.close(),
        ready: () => answer({ format: WORKLOAD_FORMAT.tag }),
    });
}

/** Read lines until their stream ends. */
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
