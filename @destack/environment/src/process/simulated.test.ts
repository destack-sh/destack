import { expect, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { TerminalSize } from "./process.ts";
import { SimulatedProcess } from "./simulated.ts";

/** A process with no arguments in the root, as the simulation's runtime runs it. */
const OPTIONS = {
    arguments: [],
    variables: {},
    workingDirectory: "/",
    id: 1,
    userId: undefined,
    executable: "/bin/bun",
    script: "/main.ts",
    runtime: { revision: "0".repeat(40), isStandalone: false },
} as const;

/** A runtime without host processes, as a page is. */
const PAGE = { host: undefined, which: () => undefined };

test("read a child's streams past their buffers", async () => {
    // print 4 MiB on standard output, past any pipe's buffer, and nothing on standard error
    await using simulation = testSimulation();
    const { process } = simulation.environment("test");
    const size = 4 * 1024 * 1024;
    const child = process.spawn(["sh", "-c", `head -c ${size} /dev/zero`], {
        stdout: "pipe",
        stderr: "pipe",
    });

    // read both streams at once, as a caller reads output and diagnostics
    const [output, diagnostics, code] = await Promise.all([
        new Response(child.stdout).arrayBuffer(),
        new Response(child.stderr).text(),
        child.exited,
    ]);

    expect([output.byteLength, diagnostics, code]).toEqual([size, "", 0]);
});

test("report terminal size and raw mode", async () => {
    // run one process on a terminal and one on a pipe
    await using simulation = testSimulation();
    const terminal = new SimulatedProcess(
        { ...OPTIONS, terminal: TerminalSize.VT100 },
        simulation,
        PAGE,
    );
    const piped = new SimulatedProcess(OPTIONS, simulation, PAGE);

    // switch the terminal to raw mode, and refuse it on the pipe
    terminal.stdin.setRawMode(true);
    expect(() => piped.stdin.setRawMode(true)).toThrow(
        new TypeError("standard input is invalid: not a terminal"),
    );
    expect({
        terminal: [terminal.stdout.columns, terminal.stdout.rows],
        piped: [piped.stdout.columns, piped.stdout.rows],
    }).toEqual({ terminal: [80, 24], piped: [undefined, undefined] });
});
