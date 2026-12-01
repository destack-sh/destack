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

test("report terminal size and raw mode", async () => {
    // run one process on a terminal and one on a pipe
    await using simulation = testSimulation();
    const terminal = new SimulatedProcess(
        { ...OPTIONS, terminal: TerminalSize.VT100 },
        simulation.scheduler,
        PAGE,
    );
    const piped = new SimulatedProcess(OPTIONS, simulation.scheduler, PAGE);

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
