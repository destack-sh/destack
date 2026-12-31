import { join } from "node:path";
import { expect, test } from "@destack/test";
import { BunProcess } from "./bun.ts";
import { Process } from "./process.ts";
import { testSimulation } from "@destack/test/world";

/** The start of the simulated clock. */
const START = Date.UTC(2026, 9, 24);

/** The time a test blocks its thread. */
const BLOCKED_MILLISECONDS = 60;

/** The time a monitor's timer runs in at least once. */
const TIMER_RUNS_MILLISECONDS = 30;

/** The child that reports errors while two listeners subscribe and one leaves, then exits. */
const REPORTER = `
import { BunProcess } from ${JSON.stringify(join(import.meta.dirname, "bun.ts"))};

const process = new BunProcess();
const hear = (name: string) => (error: unknown, kind: string) => {
    process.stdout.writeSync(\`\${name} \${kind}: \${error instanceof Error ? error.message : error}\\n\`);
};
const first = process.onFailure(hear("first"));
using _second = process.onFailure(hear("second"));
globalThis.reportError(new Error("a handled render error"));
first[Symbol.dispose]();
globalThis.reportError(new Error("another"));
process.stdout.writeSync("lived on\\n");
`;

/** The child that echoes each message from its parent until the parent disconnects. */
const ECHO = `
import { BunProcess } from ${JSON.stringify(join(import.meta.dirname, "bun.ts"))};

const { parent } = new BunProcess();
parent.on((message) => parent.send({ echo: message }));
await parent.disconnected;
`;

/** The child that writes four mebibytes to standard output at once, then exits. */
const FLOOD = `
import { BunProcess } from ${JSON.stringify(join(import.meta.dirname, "bun.ts"))};

new BunProcess().stdout.writeSync("x".repeat(4 * 1024 * 1024));
`;

/** The child that writes to standard output until a write fails, then exits. */
const UNREAD = `
import { BunProcess } from ${JSON.stringify(join(import.meta.dirname, "bun.ts"))};

const process = new BunProcess();
process.stdout.onFailure((error) => {
    process.stderr.writeSync(error.code);
    process.exit(3);
});
while (true) {
    await process.stdout.write("x".repeat(64 * 1024)).catch(() => {});
}
`;

test("read a terminal's size, absent off a terminal or for one reporting zero", () => {
    expect([
        BunProcess.size({ isTTY: true, columns: 120, rows: 40 }),
        BunProcess.size({ isTTY: true, columns: 0, rows: 0 }),
        BunProcess.size({ isTTY: false, columns: 120, rows: 40 }),
    ]).toEqual([
        { columns: 120, rows: 40 },
        { columns: undefined, rows: undefined },
        { columns: undefined, rows: undefined },
    ]);
});

test("report an error without ending the process", async () => {
    // run a child that reports an error while it listens for failures
    const simulation = testSimulation({ seed: 1, start: START });
    const { files } = simulation.environment("host");
    const directory = await files.makeTemporaryDirectory("report-");
    const script = join(directory, "report.ts");
    await files.writeTextFile(script, REPORTER);
    const host = new BunProcess();
    const child = host.spawn([host.executable, script], { stdout: "pipe", stderr: "pipe" });

    // tell each subscribed listener of each reported error, and live on to exit cleanly
    const [output, code] = await Promise.all([new Response(child.stdout).text(), child.exited]);
    expect({ output, code }).toEqual({
        output: [
            "first reported: a handled render error",
            "second reported: a handled render error",
            "second reported: another",
            "lived on",
            "",
        ].join("\n"),
        code: 0,
    });
});

test("echo through a connected child", async () => {
    // start the echoing child connected
    const simulation = testSimulation({ seed: 1, start: START });
    const { files } = simulation.environment("host");
    const directory = await files.makeTemporaryDirectory("channel-");
    const script = join(directory, "echo.ts");
    await files.writeTextFile(script, ECHO);
    const host = new BunProcess();
    const child = host.fork([host.executable, script]);

    // send a message and read the echo
    const { promise: echoed, resolve } = Promise.withResolvers<unknown>();
    using _subscription = child.channel.on(resolve);
    child.channel.send({ ping: 1 });
    const echo = await echoed;

    // disconnect and wait for the child to end
    child.channel.disconnect();
    await child.channel.disconnected;
    const code = await child.exited;

    expect({ echo, code }).toEqual({ echo: { echo: { ping: 1 } }, code: 0 });
});

test("write past a full pipe while its reader waits", async () => {
    // start a child flooding its piped output
    const simulation = testSimulation({ seed: 1, start: START });
    const { files } = simulation.environment("host");
    const directory = await files.makeTemporaryDirectory("flood-");
    const script = join(directory, "flood.ts");
    await files.writeTextFile(script, FLOOD);
    const host = new BunProcess();
    const child = host.spawn([host.executable, script], { stdout: "pipe", stderr: "pipe" });

    // read only once the pipe has long filled, then every byte
    await Bun.sleep(200);
    const [output, errors, code] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
    ]);

    expect({ length: output.length, errors, code }).toEqual({
        length: 4 * 1024 * 1024,
        errors: "",
        code: 0,
    });
});

test("report a failed write", async () => {
    // run a child and close its output after the first bytes
    const simulation = testSimulation({ seed: 1, start: START });
    const { files } = simulation.environment("host");
    const directory = await files.makeTemporaryDirectory("unread-");
    const script = join(directory, "unread.ts");
    await files.writeTextFile(script, UNREAD);
    const host = new BunProcess();
    const child = host.spawn([host.executable, script], { stdout: "pipe", stderr: "pipe" });
    const reader = child.stdout.getReader();
    await reader.read();
    await reader.cancel();

    // expect the closed pipe reported
    const [errors, code] = await Promise.all([new Response(child.stderr).text(), child.exited]);
    expect({ errors, code }).toEqual({ errors: "EPIPE", code: 3 });
});

test("monitor a blocked event loop", async () => {
    // block the thread between two timer runs
    const monitor = new BunProcess().monitorEventLoop();
    await Bun.sleep(TIMER_RUNS_MILLISECONDS);
    Bun.sleepSync(BLOCKED_MILLISECONDS);
    await Bun.sleep(TIMER_RUNS_MILLISECONDS);
    const blocked = monitor.reset();

    // expect the whole block once, and nothing directly after the reset
    expect({ isMonitored: blocked >= BLOCKED_MILLISECONDS / 1000, after: monitor.reset() }).toEqual(
        { isMonitored: true, after: 0 },
    );
});

test("replace members of a process, keeping its class's others", async () => {
    // replace the arguments of the host's process
    const host = new BunProcess();
    const process = Process.with(host, { arguments: ["check"] });

    // read what its getters answer, and run a command through it
    const { stdout } = await process.run([process.executable, "--version"]);
    expect({
        arguments: process.arguments,
        id: process.id,
        executable: process.executable,
        runtime: process.runtime,
        output: new TextDecoder().decode(stdout).trim(),
    }).toEqual({
        arguments: ["check"],
        id: host.id,
        executable: host.executable,
        runtime: host.runtime,
        output: Bun.version,
    });
});
