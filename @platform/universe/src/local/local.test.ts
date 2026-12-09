import { expect, onTestFinished, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { LocalUniverse } from "./local.ts";

test("take one port block per local universe on this computer", async () => {
    // run in a home of its own
    const simulation = testSimulation();
    onTestFinished(() => simulation[Symbol.asyncDispose]());
    const world = simulation.environment("host");
    const home = await world.files.makeTemporaryDirectory("universes-");
    const environment = { ...world, host: { ...world.host, home } };

    // open a named universe, the default ones of each runtime, then the named one again
    const opened = [];
    for (const arguments_ of [
        ["--universe", "hot"],
        [],
        ["--runtime", "workerd"],
        ["--universe", "hot"],
    ]) {
        const universe = await LocalUniverse.of(arguments_, environment);
        opened.push(universe.ports.universe);
    }

    // take the default port, a new block per other universe, then the recorded block
    expect(opened).toEqual([4110, 4100, 4120, 4110]);
});
