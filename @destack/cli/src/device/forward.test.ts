import { join } from "node:path";
import { type FetchOptions, NdjsonDecoderStream, Pipe } from "@destack/environment";
import { Simulation } from "@destack/environment/simulation";
import { expect, test } from "@destack/test";
import { testSimulationOptions } from "@destack/test/world";
import { present } from "@destack/schema";
import { CLI_DAEMON_PATH, CLI_VERSION_HEADER, DaemonClient } from "./forward.ts";

/** Create a simulated host environment rooted at `/home/ada`. */
function createEnvironment() {
    return new Simulation({
        ...testSimulationOptions(),
        seed: 1,
        start: 0,
        host: {
            os: "darwin",
            architecture: "arm64",
            version: "24.1.0",
            hostname: "mac",
            home: "/home/ada",
        },
    }).environment("mac");
}

test("forward commands through the local daemon and stream stdout, stderr and exit code", async () => {
    // set up a simulated environment with machine.json and a stubbed daemon endpoint
    let receivedHeader: string | null = null;
    let receivedAuth: string | null = null;
    let receivedBody: unknown;
    let receivedOptions: FetchOptions | undefined;
    const base = createEnvironment();
    const directory = await base.files.makeTemporaryDirectory("destack-forward-");
    await base.files.writeTextFile(
        join(directory, "machine.json"),
        JSON.stringify({ port: 4199, token: "secret-token" }),
    );
    const stdout: string[] = [];
    const stderr: string[] = [];
    const environment = {
        ...base,
        process: {
            ...base.process,
            workingDirectory: base.process.workingDirectory,
            stdin: { ...base.process.stdin, isTerminal: true },
            on: base.process.on.bind(base.process),
            variables: { DESTACK_DIRECTORY: directory, NO_COLOR: "1" },
            stdout: {
                ...base.process.stdout,
                isTerminal: false,
                columns: undefined,
                rows: undefined,
                write: async (chunk: string | Uint8Array) => {
                    stdout.push(
                        typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk),
                    );
                },
            },
            stderr: {
                ...base.process.stderr,
                isTerminal: false,
                columns: undefined,
                rows: undefined,
                write: async (chunk: string | Uint8Array) => {
                    stderr.push(
                        typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk),
                    );
                },
            },
        },
        network: {
            ...base.network,
            fetch: async (request: Request, options?: FetchOptions) => {
                // verify endpoint, bearer token, version header, and stream NDJSON frames
                receivedOptions = options;
                const url = new URL(request.url);
                if (url.pathname !== CLI_DAEMON_PATH) {
                    return new Response(null, { status: 404 });
                }
                receivedAuth = request.headers.get("authorization");
                receivedHeader = request.headers.get(CLI_VERSION_HEADER);
                const body = present(request.body, "the request's body");
                const reader = Pipe.through(body, new NdjsonDecoderStream()).getReader();
                receivedBody = (await reader.read()).value;
                const frames = [
                    JSON.stringify({ stdout: "hello\n" }),
                    JSON.stringify({ stderr: "warn\n" }),
                    JSON.stringify({ exit: 0 }),
                ].join("\n");

                return new Response(`${frames}\n`, {
                    status: 200,
                    headers: { "content-type": "application/x-ndjson" },
                });
            },
        },
    };

    // forward a regular command and verify streamed output and exit code
    const code = await DaemonClient.run(["tasks", "--limit", "5", "--json"], environment);

    expect([code, stdout.join(""), stderr.join(""), receivedAuth, receivedHeader]).toEqual([
        0,
        "hello\n",
        "warn\n",
        "Bearer secret-token",
        import.meta.destack.package.version,
    ]);
    expect(receivedBody).toMatchObject({
        words: ["tasks", "--limit", "5", "--json"],
        variables: { DESTACK_DIRECTORY: directory, NO_COLOR: "1" },
    });

    // leave the connection open while the command is silent
    expect(receivedOptions).toEqual({ timeout: false });
});

test("fall back in-process for local commands, missing machine.json, or version skew", async () => {
    // set up a simulated environment returning 409 on version skew
    const base = createEnvironment();
    const directory = await base.files.makeTemporaryDirectory("destack-forward-");
    const environment = {
        ...base,
        process: {
            ...base.process,
            workingDirectory: base.process.workingDirectory,
            stdin: base.process.stdin,
            stdout: base.process.stdout,
            stderr: base.process.stderr,
            on: base.process.on.bind(base.process),
            variables: { DESTACK_DIRECTORY: directory },
        },
        network: {
            ...base.network,
            fetch: async () => new Response(null, { status: 409 }),
        },
    };

    // bypass local commands and missing machine.json
    const version = await DaemonClient.run(["--version"], environment);
    const localCommand = await DaemonClient.run(["login"], environment);
    const missing = await DaemonClient.run(["tasks"], environment);

    // fall back on 409 version skew once machine.json exists
    await base.files.writeTextFile(
        join(directory, "machine.json"),
        JSON.stringify({ port: 4199, token: "secret-token" }),
    );
    const skewed = await DaemonClient.run(["tasks"], environment);

    expect([version, localCommand, missing, skewed]).toEqual([
        undefined,
        undefined,
        undefined,
        undefined,
    ]);
});

/** Open an environment whose daemon answers a request, over an input that stays open. */
async function openForwarding(fetch: (request: Request) => Promise<Response>) {
    // write the daemon's endpoint
    const base = createEnvironment();
    const directory = await base.files.makeTemporaryDirectory("destack-forward-");
    const machine = JSON.stringify({ port: 4199, token: "secret-token" });
    await base.files.writeTextFile(join(directory, "machine.json"), machine);

    // record the reads of the input, and the listeners of a signal
    let reads = 0;
    const listeners = new Set<() => void>();
    const readable = new ReadableStream<Uint8Array>(
        {
            pull: async () => {
                reads += 1;
                await Promise.withResolvers<void>().promise;
            },
        },
        { highWaterMark: 0 },
    );
    const environment = {
        ...base,
        process: {
            ...base.process,
            stdin: { ...base.process.stdin, readable, isTerminal: false },
            stdout: base.process.stdout,
            stderr: base.process.stderr,
            workingDirectory: base.process.workingDirectory,
            variables: { DESTACK_DIRECTORY: directory },
            on: (_signal: string, listener: () => void) => {
                listeners.add(listener);

                return { [Symbol.dispose]: () => listeners.delete(listener) };
            },
        },
        network: { ...base.network, fetch },
    };

    return {
        environment,
        reads: () => reads,
        interrupt: () => listeners.forEach((listener) => listener()),
    };
}

test("end with the command while its input stays open", async () => {
    // answer an exit while the input has no end
    const { environment } = await openForwarding(
        async () => new Response(`${JSON.stringify({ exit: 3 })}\n`),
    );
    expect(await DaemonClient.run(["tasks"], environment)).toBe(3);
});

test("leave the input to the process where the daemon refuses the command", async () => {
    // refuse a client of another version
    const { environment, reads } = await openForwarding(
        async () => new Response(null, { status: 409 }),
    );
    expect([await DaemonClient.run(["tasks"], environment), reads()]).toEqual([undefined, 0]);
});

test("end an interrupted command instead of running it again", async () => {
    // interrupt a command the daemon has not answered yet
    const started = Promise.withResolvers<void>();
    const { environment, interrupt } = await openForwarding(
        async (request) =>
            await new Promise((_resolve, reject) => {
                request.signal.addEventListener("abort", () => reject(request.signal.reason));
                started.resolve();
            }),
    );
    const running = DaemonClient.run(["tasks"], environment);
    await started.promise;
    interrupt();
    expect(await running).toBe(130);
});

/** Fail each request by a connection's code. */
function failFetch(code: string): () => Promise<Response> {
    return () => Promise.reject(Object.assign(new Error("the connection failed"), { code }));
}

test("run a command again only where no daemon took it", async () => {
    // refuse one connection, then break one the daemon had
    const refused = await openForwarding(failFetch("ConnectionRefused"));
    const broken = await openForwarding(failFetch("ECONNRESET"));
    expect(await DaemonClient.run(["tasks"], refused.environment)).toBe(undefined);
    expect(await DaemonClient.run(["tasks"], broken.environment)).toBe(1);
});
