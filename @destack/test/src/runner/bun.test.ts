import { testHost } from "../host/index.ts";
import { expect, test } from "./bun.ts";

/** The directory of the files the tests run. */
const FIXTURES = new URL("../../tests/fixture/", import.meta.url).pathname;

/** The module that prepares a run. */
const PRELOAD = new URL("preload.ts", import.meta.url).pathname;

/** The module that transforms the packages' modules. */
const TRANSFORM = new URL(import.meta.resolve("@destack/package/bun/preload")).pathname;

/** The directory of the packages. */
const PACKAGES = new URL("../../../", import.meta.url).pathname;

/** The source excerpts and the frames of the runner and Bun, which move with the runner. */
const FRAMES = /^\s*(?:\d+ \||\^$|at .*(?:src\/runner|node:async_hooks))/u;

test("show where hanging tests wait", async () => {
    // run a file with a wait, a plain promise, a condition and a test that ends
    expect(await run("hang.ts")).toEqual({
        code: 1,
        lines: [
            "error: test 'wait for a signal' still runs, waiting at:",
            "1 open for 0 ms:",
            "at abortable (environment/src/clock/wait.ts)",
            "at <anonymous> (test/tests/fixture/hang.ts)",
            "(fail) wait for a signal [0ms]",
            "  ^ this test timed out after 100ms.",
            "error: test 'await a promise' still runs, waiting at:",
            "no recorded wait",
            "(fail) await a promise [0ms]",
            "  ^ this test timed out after 100ms.",
            "error: test 'wait for a condition' still runs, waiting at:",
            "1 open for 0 ms:",
            "at until (environment/src/simulation/simulation.ts)",
            "at <anonymous> (test/tests/fixture/hang.ts)",
            "--",
            "1 open for 0 ms:",
            "at #wait (environment/src/clock/simulated.ts)",
            "at <anonymous> (test/tests/fixture/hang.ts)",
            "(fail) wait for a condition [0ms]",
            "  ^ this test timed out after 100ms.",
            "(pass) end at once [0ms]",
            " 1 pass",
            " 3 fail",
            "Ran 4 tests across 1 file. [0ms]",
        ],
    });
});

test("show every failure of a test", async () => {
    // run a file whose test fails in its body, its disposal and its hooks
    const { code, lines } = await run("fail.ts");
    const errors = lines.filter((line) => line.startsWith("error: "));

    expect({ code, errors }).toEqual({
        code: 1,
        errors: [
            "error: body",
            "error: disposal",
            "error: failed hook",
            "error: last finished hook",
            "error: first finished hook",
        ],
    });
});

test("clean up after a test on one database", async () => {
    // run a file whose cleanup fails, which shows that it ran
    const { code, lines } = await run("clean.ts");
    expect({ code, errors: lines.filter((line) => line.startsWith("error: ")) }).toEqual({
        code: 1,
        errors: ["error: closed"],
    });
});

/** Run a fixture's tests and read its lines without times, positions and frames. */
async function run(file: string): Promise<{ readonly code: number; readonly lines: string[] }> {
    // give it only what it needs, as Bun writes other lines on GitHub and for an agent
    const { process } = testHost();
    const preloads = [TRANSFORM, PRELOAD].map((module) => `--preload=${module}`);
    const command = ["bun", "test", "--timeout=100", ...preloads, `${FIXTURES}${file}`];
    const variables = Object.fromEntries(
        ["PATH", "HOME", "TMPDIR", "DESTACK_VERSION"].flatMap((name) => {
            const value = process.variables[name];

            return value === undefined ? [] : [[name, value]];
        }),
    );
    const { code, stderr } = await process.run(command, { variables });

    // write its lines without times and positions
    const lines = new TextDecoder()
        .decode(stderr)
        .replaceAll(PACKAGES, "")
        .replaceAll(/\[[\d.]+m?s\]/gu, "[0ms]")
        .replaceAll(/for \d+ ms/gu, "for 0 ms")
        .replaceAll(/:\d+:\d+\)/gu, ")")
        .split("\n")
        .filter((line) => line !== "" && !FRAMES.test(line));

    return { code, lines: lines.slice(1) };
}
