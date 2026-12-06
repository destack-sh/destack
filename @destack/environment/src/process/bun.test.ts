import { totalmem } from "node:os";
import { join } from "node:path";
import { expect, test } from "@destack/test";
import { Simulation } from "../simulation/index.ts";
import { BunProcess } from "./bun.ts";
import { testSimulationOptions } from "@destack/test/world";

/** The start of the simulated clock. */
const START = Date.UTC(2026, 9, 24);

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

test("report an error without ending the process", async () => {
    // run a child that reports an error while it listens for failures
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 1,
        start: START,
    });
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
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 1,
        start: START,
    });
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
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: 1,
        start: START,
    });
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

test("count reclaimable memory as available", () => {
    // read the memory new work may take, some of the machine's and never more
    const available = new BunProcess().availableMemory();
    expect({ isSome: available > 0, isWithin: available <= totalmem() }).toEqual({
        isSome: true,
        isWithin: true,
    });
});
