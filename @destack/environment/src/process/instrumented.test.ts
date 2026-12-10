import { expect, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";

test("span commands by executable", async () => {
    // run a command that exits at once on a node's process
    await using simulation = testSimulation();
    const { process } = simulation.environment("node");
    await simulation.wait(process.run([process.executable, "--version"]));

    // read the command's span by its executable, and its duration's count
    const runs = simulation.telemetry.spans
        .filter((span) => span.name === "destack.process.run")
        .map((span) => span.attributes["process.executable.name"]);
    const counts = await simulation.telemetry.counts();
    const executable = process.executable.split("/").at(-1);
    expect({ runs, timed: counts["destack.process.run.duration.count"] }).toEqual({
        runs: [executable],
        timed: 1,
    });
});

test("fail a child's exit unless it reports an outcome", async () => {
    // spawn two children exiting with 1, one of them declaring 1 an outcome
    await using simulation = testSimulation();
    const { process } = simulation.environment("node");
    const exiting = [process.executable, "-e", "process.exit(1)"];
    await simulation.wait(process.spawn(exiting).exited);
    await simulation.wait(process.spawn(exiting, { outcomes: [1] }).exited);

    // record both exits, failing only the undeclared one
    const children = simulation.telemetry.spans
        .filter((span) => span.name === "destack.process.child")
        .map((span) => [span.attributes["process.exit.code"], span.status.code]);
    expect(children).toEqual([
        [1, 2],
        [1, 0],
    ]);
});
