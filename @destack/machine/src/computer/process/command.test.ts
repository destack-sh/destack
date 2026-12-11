import { expect, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { Command } from "./command.ts";

test("record an outcome exit without an error status", async () => {
    // run a command exiting with 1, declaring 1 an outcome
    await using simulation = testSimulation();
    const host = simulation.environment("node");
    const exiting = [host.process.executable, "-e", "process.exit(1)"];
    const result = await simulation.wait(
        Command.run(host, exiting, { timeout: 10_000, outcomes: [1] }),
    );

    // return the exit code, and record the child's span without an error
    const children = simulation.telemetry.spans
        .filter((span) => span.name === "destack.process.child")
        .map((span) => [span.attributes["process.exit.code"], span.status.code]);
    expect({ code: result.code, children }).toEqual({ code: 1, children: [[1, 0]] });
});
