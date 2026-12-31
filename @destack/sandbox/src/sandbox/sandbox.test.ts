import { Uuid } from "@destack/schema";
import { TEST_START, testSimulation } from "@destack/test/world";
import { join } from "node:path";
import type { OperatingSystem } from "@destack/environment";
import { testHost } from "@destack/test/host";
import { test, expect, refusal } from "@destack/test";
import { launcherCommand } from "../bun/command.ts";
import { Sandbox } from "./sandbox.ts";

/** The errors a denied read and a denied write report, by platform. */
const DENIED_FAILURES: Partial<Record<OperatingSystem, readonly string[]>> = {
    darwin: ["EPERM", "EPERM"],
    linux: ["ENOENT", "EROFS"],
};

/** What creating a user namespace reports: macOS has no such program, the filter answers ENOSYS. */
const NAMESPACE_FAILURES: Partial<Record<OperatingSystem, string>> = {
    darwin: "ENOENT",
    linux: "unshare: unshare failed: Function not implemented",
};

/** The search path of a launcher a test starts itself. */
const LAUNCHER_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";

/** Make a world on the host's platform, and a real temporary directory in it. */
async function world(prefix: string) {
    const simulation = testSimulation({ seed: 1, start: TEST_START, host: testHost().host });
    const environment = simulation.environment("host");
    const { files } = environment;
    const directory = await files.realPath(await files.makeTemporaryDirectory(prefix));

    return { simulation, environment, directory };
}

/** Read a stream's text up to its end. */
function text(stream: ReadableStream<Uint8Array>): Promise<string> {
    return new Response(stream).text();
}

/** Read a stream's first chunk, and its whole text once it ends. */
function split(stream: ReadableStream<Uint8Array>): {
    first: Promise<string>;
    whole: Promise<string>;
} {
    const [head, whole] = stream.tee();
    const first = head
        .getReader()
        .read()
        .then(({ value }) => new TextDecoder().decode(value));

    return { first, whole: text(whole) };
}

test("isolate the workload", async () => {
    // write a readable and a private file in a world
    const { simulation, environment, directory } = await world("destack-sandbox-");
    await using _simulation = simulation;
    const { files, process, host } = environment;
    const permitted = join(directory, "permitted.txt");
    const forbidden = join(directory, "forbidden.txt");
    await files.writeTextFile(permitted, "permitted");
    await files.writeTextFile(forbidden, "private");

    // execute the actual runtime with only one readable application file
    await using sandbox = await Sandbox.start(
        {
            executable: process.executable,
            arguments: [
                "--no-env-file",
                "-e",
                `
                import { readFile, writeFile } from "node:fs/promises";
                const failures = [];
                for (const operation of [
                    () => readFile(${JSON.stringify(forbidden)}),
                    () => writeFile(${JSON.stringify(permitted)}, "changed"),
                ]) {
                    try { await operation(); failures.push("allowed"); }
                    catch (error) { failures.push(error.code); }
                }
                const child = Bun.spawn(["/bin/cat", ${JSON.stringify(forbidden)}], { stdout: "pipe", stderr: "ignore" });
                const childCode = await child.exited;
                console.log(JSON.stringify({
                    content: await readFile(${JSON.stringify(permitted)}, "utf8"),
                    failures,
                    childCode,
                    environment: process.env.DESTACK_SANDBOX_TEST,
                    inherited: process.env.USER ?? null,
                }));
            `,
            ],
            directory,
            environment: { DESTACK_SANDBOX_TEST: "explicit" },
            read: [permitted],
            write: [],
            network: [],
            sockets: [],
            listening: "denied",
            isPublicOnly: false,
        },
        environment,
    );
    const output = text(sandbox.stdout);
    const error = text(sandbox.stderr);
    expect(await sandbox.exited, await error).toEqual({ code: 0, signal: null });
    expect(JSON.parse(await output)).toEqual({
        content: "permitted",
        failures: DENIED_FAILURES[host.os],
        childCode: 1,
        environment: "explicit",
        inherited: null,
    });
});

test("refuse a user namespace", async () => {
    // create a namespace from inside a sandbox, reporting how it fails
    const { simulation, environment, directory } = await world("destack-sandbox-");
    await using _simulation = simulation;
    const { process, host } = environment;
    await using sandbox = await Sandbox.start(
        {
            executable: process.executable,
            arguments: [
                "--no-env-file",
                "-e",
                `
                try {
                    const child = Bun.spawnSync(["/usr/bin/unshare", "--user", "/bin/true"]);
                    console.log(child.stderr.toString());
                } catch (error) {
                    console.log(error.code);
                }
            `,
            ],
            directory,
            environment: {},
            read: [],
            write: [],
            network: [],
            sockets: [],
            listening: "denied",
            isPublicOnly: false,
        },
        environment,
    );
    const output = text(sandbox.stdout);
    const error = text(sandbox.stderr);

    expect(await sandbox.exited, await error).toEqual({ code: 0, signal: null });
    expect((await output).trim()).toBe(NAMESPACE_FAILURES[host.os]);
});

test("write below a readable folder", async () => {
    // write a readable folder with a writable folder in it, and a writable file in another
    const { simulation, environment, directory } = await world("destack-sandbox-nested-");
    await using _simulation = simulation;
    const { files, process } = environment;
    const notes = join(directory, "notes");
    const cache = join(notes, "cache");
    const database = join(notes, "data", "notes.db");
    await files.mkdir(cache, { recursive: true });
    await files.mkdir(join(notes, "data"));
    await files.writeTextFile(join(notes, "readme.txt"), "read");
    await files.writeTextFile(database, "old");

    // read the readable folder, and write each writable path in it
    await using sandbox = await Sandbox.start(
        {
            executable: process.executable,
            arguments: [
                "--no-env-file",
                "-e",
                `
                import { readFile, writeFile } from "node:fs/promises";
                await writeFile(${JSON.stringify(join(cache, "written.txt"))}, "written");
                await writeFile(${JSON.stringify(database)}, "new");
                console.log(await readFile(${JSON.stringify(join(notes, "readme.txt"))}, "utf8"));
            `,
            ],
            directory,
            environment: {},
            read: [notes],
            write: [cache, database],
            network: [],
            sockets: [],
            listening: "denied",
            isPublicOnly: false,
        },
        environment,
    );
    const output = text(sandbox.stdout);
    const error = text(sandbox.stderr);
    expect(await sandbox.exited, await error).toEqual({ code: 0, signal: null });
    expect([
        await output,
        await files.readTextFile(join(cache, "written.txt")),
        await files.readTextFile(database),
    ]).toEqual(["read\n", "written", "new"]);
});

test("drop the parent connection", async () => {
    // report from inside the sandbox whether descriptor 3 takes a write
    const { simulation, environment, directory } = await world("destack-sandbox-descriptor-");
    await using _simulation = simulation;
    await using sandbox = await Sandbox.start(
        {
            executable: "/bin/sh",
            arguments: ["-c", "if { true >&3; } 2>/dev/null; then echo open; else echo closed; fi"],
            directory,
            environment: {},
            read: [],
            write: [],
            network: [],
            sockets: [],
            listening: "denied",
            isPublicOnly: false,
        },
        environment,
    );
    const output = text(sandbox.stdout);
    const error = text(sandbox.stderr);
    expect(await sandbox.exited, await error).toEqual({ code: 0, signal: null });
    expect(await output).toBe("closed\n");
});

test("isolate network permissions", async () => {
    // serve a page on a real loopback port, which a world's network cannot offer a sandbox
    const { simulation, environment, directory } = await world("destack-sandbox-network-");
    await using _simulation = simulation;
    const server = testHost().server.http({
        hostname: "127.0.0.1",
        port: 0,
        fetch: () => new Response("allowed"),
    });
    const { port } = server.url;
    const url = `http://127.0.0.1:${port}`;

    try {
        // run the same client under two independent proxy policies
        const results = await Promise.all(
            [true, false].map(async (allowed) => {
                await using sandbox = await Sandbox.start(
                    {
                        executable: environment.process.executable,
                        arguments: [
                            "--no-env-file",
                            "-e",
                            `
                    const url = ${JSON.stringify(url)};
                    const { connect } = await import("node:net");
                    const direct = await new Promise((resolve) => {
                        const socket = connect({ host: "127.0.0.1", port: ${port} });
                        socket.once("connect", () => { socket.destroy(); resolve("allowed"); });
                        socket.once("error", () => resolve("denied"));
                    });
                    const proxy = process.env.HTTP_PROXY?.replace("localhost", "127.0.0.1");
                    let result = { direct, status: null, text: null };
                    if (proxy) {
                        const response = await fetch(url, { proxy, signal: AbortSignal.timeout(1000) });
                        result = { direct, status: response.status, text: response.ok ? await response.text() : null };
                    }
                    console.log(JSON.stringify(result));
                `,
                        ],
                        directory,
                        environment: {},
                        read: [],
                        write: [],
                        network: allowed ? [`127.0.0.1:${port}`] : [],
                        sockets: [],
                        listening: "denied",
                        isPublicOnly: false,
                    },
                    environment,
                );
                const output = text(sandbox.stdout);
                const errors = text(sandbox.stderr);
                expect(await sandbox.exited, await errors).toEqual({ code: 0, signal: null });

                const parsed: unknown = JSON.parse(await output);

                return parsed;
            }),
        );
        expect(results).toEqual([
            { direct: "denied", status: 200, text: "allowed" },
            { direct: "denied", status: 403, text: null },
        ]);
    } finally {
        await server.stop(true);
    }
});

test("stop gracefully", async () => {
    // start a workload that prints once it runs, and again once it stops
    const { simulation, environment, directory } = await world("destack-sandbox-stop-");
    await using _simulation = simulation;
    await using sandbox = await Sandbox.start(
        {
            executable: environment.process.executable,
            arguments: [
                "--no-env-file",
                "-e",
                `
                process.on("SIGTERM", () => { console.log("stopped"); process.exit(0); });
                setInterval(() => {}, 1000);
                console.log("ready");
            `,
            ],
            directory,
            environment: {},
            read: [],
            write: [],
            network: [],
            sockets: [],
            listening: "denied",
            isPublicOnly: false,
        },
        environment,
    );
    const output = split(sandbox.stdout);
    const errors = text(sandbox.stderr);
    await output.first;

    // refuse an invalid grace period, then share one stop
    expect(await refusal(() => sandbox.stop(-1))).toEqual([
        "BAD_REQUEST",
        "GRACE_PERIOD_INVALID",
        "grace period is invalid: must be between 0 and 300000 milliseconds",
    ]);
    const stopping = sandbox.stop(1000);
    expect(sandbox.stop(0)).toBe(stopping);
    expect(await stopping, await errors).toEqual({ code: 0, signal: null });
    expect(await output.whole).toBe("ready\nstopped\n");
});

test("preserve arguments and failures", async () => {
    // run a workload that prints its last argument and fails
    const { simulation, environment, directory } = await world("destack-sandbox-exit-");
    await using _simulation = simulation;
    const argument = "quote' dollar$ semicolon; newline\n literal";
    await using sandbox = await Sandbox.start(
        {
            executable: environment.process.executable,
            arguments: [
                "--no-env-file",
                "-e",
                "console.log(process.argv.at(-1)); process.exit(7)",
                argument,
            ],
            directory,
            environment: {},
            read: [],
            write: [],
            network: [],
            sockets: [],
            listening: "denied",
            isPublicOnly: false,
        },
        environment,
    );
    const output = text(sandbox.stdout);
    const errors = text(sandbox.stderr);
    expect(await sandbox.exited, await errors).toEqual({ code: 7, signal: null });
    expect(await output).toBe(`${argument}\n`);
    expect(await sandbox.stop()).toEqual({ code: 7, signal: null });
});

test("terminate ignoring workloads", async () => {
    // start a workload that ignores SIGTERM
    const { simulation, environment, directory } = await world("destack-sandbox-kill-");
    await using _simulation = simulation;
    await using sandbox = await Sandbox.start(
        {
            executable: environment.process.executable,
            arguments: [
                "--no-env-file",
                "-e",
                "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000); console.log('ready')",
            ],
            directory,
            environment: {},
            read: [],
            write: [],
            network: [],
            sockets: [],
            listening: "denied",
            isPublicOnly: false,
        },
        environment,
    );
    const output = split(sandbox.stdout);
    const errors = text(sandbox.stderr);
    await output.first;
    expect(await sandbox.stop(20), await errors).toEqual({ code: null, signal: "SIGKILL" });
    expect(await output.whole).toBe("ready\n");
});

test("reject failed cleanup", async () => {
    // make a private subdirectory unreadable before exiting successfully
    const { simulation, environment, directory } = await world("destack-sandbox-cleanup-");
    await using _simulation = simulation;
    const { files } = environment;
    const sandbox = await Sandbox.start(
        {
            executable: environment.process.executable,
            arguments: [
                "--no-env-file",
                "-e",
                `
                import {mkdir, writeFile, chmod} from 'node:fs/promises';
                const directory = process.env.TMPDIR + '/locked';
                await mkdir(directory);
                await writeFile(directory + '/file', 'private');
                await chmod(directory, 0);
                console.log(process.env.TMPDIR);
            `,
            ],
            directory,
            environment: {},
            read: [],
            write: [],
            network: [],
            sockets: [],
            listening: "denied",
            isPublicOnly: false,
        },
        environment,
    );
    const failed = refusal(sandbox.exited);
    const errors = text(sandbox.stderr);
    const temporary = (await text(sandbox.stdout)).trim();
    try {
        expect(await failed).toEqual([
            "INTERNAL_SERVER_ERROR",
            "STOP_BROKEN",
            "cannot remove the sandbox's temporary directory",
        ]);
        await errors;
    } finally {
        await files.chmod(join(temporary, "locked"), 0o700);
        await files.remove(temporary, { recursive: true });
    }
});

test("stop on client disconnect", async () => {
    // start a launcher by hand, connected, with its own temporary directory
    const { simulation, environment, directory } = await world("destack-sandbox-parent-");
    await using _simulation = simulation;
    const { files, process } = environment;
    const temporary = await files.realPath(await files.makeTemporaryDirectory("launcher-"));
    const command = launcherCommand(process);
    const launcher = process.fork([command.executable, ...command.arguments], {
        isService: true,
        workingDirectory: directory,
        variables: {
            PATH: LAUNCHER_PATH,
            HOME: temporary,
            TMPDIR: temporary,
            CLAUDE_CODE_TMPDIR: temporary,
            DESTACK_VERSION: import.meta.destack.package.version,
        },
        stdout: "pipe",
        stderr: "pipe",
    });
    const output = split(launcher.stdout);
    const errors = text(launcher.stderr);

    // disconnect only after the restricted application has started, marked in its command line
    const marker = `destack-sandbox-orphan-${Uuid.v4(environment.random)}`;
    launcher.channel.send({
        type: "start",
        options: {
            executable: process.executable,
            arguments: [
                "--no-env-file",
                "-e",
                `console.log("started"); setInterval(() => {}, 1000); // ${marker}`,
            ],
            directory,
            environment: {},
            read: [],
            write: [],
            network: [],
            sockets: [],
            listening: "denied",
            isPublicOnly: false,
        },
    });
    await output.first;
    launcher.channel.disconnect();

    // wait for the launcher to reap its workload and release the proxies
    expect({ code: await launcher.exited, signal: launcher.signal }, await errors).toEqual({
        code: 0,
        signal: undefined,
    });

    // find no process running the marked application, whatever process namespace it ran in
    const listing = process.spawn(["/usr/bin/pgrep", "-f", marker], { stdout: "ignore" });
    expect(await listing.exited).toBe(1);
});

test("pass input and serve the host", async () => {
    // start a workload that reads its greeting and serves it on the socket the sandbox names
    const { simulation, environment, directory } = await world("destack-sandbox-");
    await using _simulation = simulation;
    await using sandbox = await Sandbox.start(
        {
            executable: environment.process.executable,
            arguments: [
                "--no-env-file",
                "-e",
                `
                const greeting = (await new Response(Bun.stdin.stream()).text()).trim();
                Bun.serve({ unix: process.env.DESTACK_SERVER_SOCKET, fetch: () => new Response(greeting) });
                console.log("serving");
            `,
            ],
            directory,
            environment: {},
            read: [],
            write: [],
            network: [],
            sockets: [],
            listening: "denied",
            isPublicOnly: false,
        },
        environment,
    );
    const writer = sandbox.stdin.getWriter();
    await writer.write(new TextEncoder().encode("hello\n"));
    await writer.close();

    // fetch the greeting through the workload's socket once it serves
    await sandbox.stdout.getReader().read();
    const answer = await testHost().network.fetch(new Request("http://workload/"), {
        unix: sandbox.socket,
    });
    expect(await answer.text()).toBe("hello");
});

test("bind loopback ports", async () => {
    // listen on a loopback port inside the sandbox, and connect to it from there
    const { simulation, environment, directory } = await world("destack-sandbox-loopback-");
    await using _simulation = simulation;
    await using sandbox = await Sandbox.start(
        {
            executable: environment.process.executable,
            arguments: [
                "--no-env-file",
                "-e",
                `
                const { createServer, connect } = await import("node:net");
                const server = createServer((peer) => peer.end("own"));
                await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
                const answer = await new Promise((resolve, reject) => {
                    const socket = connect(server.address().port, "127.0.0.1");
                    let text = "";
                    socket.on("data", (chunk) => (text += chunk));
                    socket.once("end", () => resolve(text));
                    socket.once("error", reject);
                });
                server.close();
                console.log(answer);
            `,
            ],
            directory,
            environment: {},
            read: [],
            write: [],
            network: [],
            sockets: [],
            listening: "loopback",
            isPublicOnly: false,
        },
        environment,
    );
    const output = text(sandbox.stdout);
    const errors = text(sandbox.stderr);
    expect(await sandbox.exited, await errors).toEqual({ code: 0, signal: null });
    expect(await output).toBe("own\n");
});

test("use temporary Unix sockets", async () => {
    // serve a socket below the temporary folder, and connect to it
    const { simulation, environment, directory } = await world("destack-sandbox-socket-");
    await using _simulation = simulation;
    await using sandbox = await Sandbox.start(
        {
            executable: environment.process.executable,
            arguments: [
                "--no-env-file",
                "-e",
                `
                const { createServer, connect } = await import("node:net");
                const path = process.env.TMPDIR + "/channel.sock";
                const server = createServer((peer) => peer.end("joined"));
                await new Promise((resolve) => server.listen(path, resolve));
                const answer = await new Promise((resolve, reject) => {
                    const socket = connect(path);
                    let text = "";
                    socket.on("data", (chunk) => (text += chunk));
                    socket.once("end", () => resolve(text));
                    socket.once("error", reject);
                });
                server.close();
                console.log(answer);
            `,
            ],
            directory,
            environment: {},
            read: [],
            write: [],
            network: [],
            sockets: [],
            listening: "denied",
            isPublicOnly: false,
        },
        environment,
    );
    const output = text(sandbox.stdout);
    const errors = text(sandbox.stderr);
    expect(await sandbox.exited, await errors).toEqual({ code: 0, signal: null });
    expect(await output).toBe("joined\n");
});

test("allow declared loopback egress", async () => {
    // start a local HTTP server standing in for the machine's loopback egress
    const { simulation, environment, directory } = await world("destack-sandbox-private-");
    await using _simulation = simulation;
    let hits = 0;
    const target = testHost().server.http({
        hostname: "127.0.0.1",
        port: 0,
        fetch: () => {
            hits += 1;

            return new Response("egress-ok", { status: 200 });
        },
    });
    try {
        const probe = async (
            url: string,
            network: readonly string[],
            isPublicOnly: boolean,
        ): Promise<string> => {
            await using sandbox = await Sandbox.start(
                {
                    executable: environment.process.executable,
                    arguments: [
                        "--no-env-file",
                        "-e",
                        `
                    try {
                        const response = await fetch(${JSON.stringify(url)}, {
                            signal: AbortSignal.timeout(3000),
                        });
                        console.log("status:" + response.status + ":" + (await response.text()));
                    } catch (error) {
                        console.log("refused:" + (error instanceof Error ? error.name : String(error)));
                    }
                `,
                    ],
                    directory,
                    environment: {},
                    read: [],
                    write: [],
                    network: [...network],
                    sockets: [],
                    listening: "denied",
                    isPublicOnly,
                },
                environment,
            );
            const output = (await text(sandbox.stdout)).trim();
            const errors = await text(sandbox.stderr);
            expect(await sandbox.exited, errors).toEqual({ code: 0, signal: null });

            return output;
        };

        // allow declared loopback egress under isPublicOnly and refuse undeclared targets
        const egress = await probe(target.url.href, [target.url.host], true);
        const hitsAfterEgress = hits;
        const undeclared = await probe(target.url.href, ["api.example.com:443"], true);
        const hitsAfterUndeclared = hits;
        expect({ egress, hitsAfterEgress, undeclared, hitsAfterUndeclared }).toEqual({
            egress: "status:200:egress-ok",
            hitsAfterEgress: 1,
            undeclared: "status:403:Connection blocked by network allowlist",
            hitsAfterUndeclared: 1,
        });
    } finally {
        await target.stop(true);
    }
});
