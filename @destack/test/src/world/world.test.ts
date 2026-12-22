import { expect, test } from "../index.ts";
import { testHost } from "../host/index.ts";
import { TRACE_VARIABLE } from "../config/variable.ts";
import { summarize, testSimulation } from "./world.ts";

test("trace a fast test's world when the run traces every world", async ({ task }) => {
    // summarise a world of a test well within its tier, once untraced and once traced
    const simulation = testSimulation();
    await summarize(simulation.telemetry, task, {});
    const untraced = task.meta.worlds ?? [];
    await summarize(simulation.telemetry, task, { [TRACE_VARIABLE]: "1" });

    // write no summary untraced, then the traced world's file at the test's path
    const { process } = testHost();
    expect([untraced, task.meta.worlds?.map((world) => world.trace?.file)]).toEqual([
        [],
        [
            `${process.workingDirectory}/.destack/test/trace/trace-a-fast-test-s-world-when-the-run-traces-every-world-0.otlp.jsonl`,
        ],
    ]);
});
