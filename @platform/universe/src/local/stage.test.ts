import { expect, onTestFinished, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { LocalStage } from "./stage.ts";

test("take one port block per stage on this computer", async () => {
    // run in a home of its own
    const simulation = testSimulation();
    onTestFinished(() => simulation[Symbol.asyncDispose]());
    const world = simulation.environment("host");
    const home = await world.files.makeTemporaryDirectory("stages-");
    const environment = { ...world, host: { ...world.host, home } };

    // open a named stage, the default ones of each runtime, then the named one again
    const opened = [];
    for (const arguments_ of [
        ["--universe", "hot"],
        [],
        ["--runtime", "workerd"],
        ["--universe", "hot"],
    ]) {
        const stage = await LocalStage.of(arguments_, environment);
        opened.push(stage.ports.universe);
    }

    // give the default Bun stage its port, each other stage its own block, and a stage its block again
    expect(opened).toEqual([4110, 4100, 4120, 4110]);
});
