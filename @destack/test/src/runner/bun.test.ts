import { testHost } from "../host/index.ts";
import { expect, test } from "./bun.ts";

/** The file whose tests hang. */
const FILE = new URL("../../tests/fixture/hang.ts", import.meta.url).pathname;

/** The module that prepares a run. */
const PRELOAD = new URL("preload.ts", import.meta.url).pathname;

/** The directory of the packages. */
const PACKAGES = new URL("../../../", import.meta.url).pathname;

/** The source excerpts and the frames of the runner and Bun, which move with the runner. */
const FRAMES = /^\s*(?:\d+ \||\^$|at .*(?:src\/runner|node:async_hooks))/u;

test("show where hanging tests wait", async () => {
    // run a file with a wait, a plain promise and a test that ends
    const { process } = testHost();
    const command = ["bun", "test", "--timeout=100", `--preload=${PRELOAD}`, FILE];

    // give it only what it needs, as Bun writes other lines on GitHub and for an agent
    const variables = Object.fromEntries(
        ["PATH", "HOME", "TMPDIR"].flatMap((name) => {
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

    expect({ code, lines: lines.slice(1) }).toEqual({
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
            "(pass) end at once [0ms]",
            " 1 pass",
            " 2 fail",
            "Ran 3 tests across 1 file. [0ms]",
        ],
    });
});
