import { join } from "node:path";
import { Simulation } from "@destack/environment/simulation";
import { expect, test } from "@destack/test";
import { testSimulationOptions } from "@destack/test/world";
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
            stdin: base.process.stdin,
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
            fetch: async (request: Request) => {
                // verify endpoint, bearer token, version header, and stream NDJSON frames
                const url = new URL(request.url);
                if (url.pathname !== CLI_DAEMON_PATH) {
                    return new Response(null, { status: 404 });
                }
                receivedAuth = request.headers.get("authorization");
                receivedHeader = request.headers.get(CLI_VERSION_HEADER);
                const text = await request.text();
                receivedBody = JSON.parse(text.split("\n")[0] ?? "");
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
