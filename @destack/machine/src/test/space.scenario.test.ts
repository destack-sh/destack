import { expect, test } from "@destack/test";
import { Recording } from "@destack/test/scenario";
import { fixtureBuild } from "./build.ts";
import { ids, TestSpace } from "./space.ts";

/** The moment the simulated world starts at, the stack's template's: 2026-10-01T00:00:00Z. */
const START = Date.UTC(2026, 9, 1);

test("open a space from its template", async () => {
    // open the fixture's space in a stopped fork of its template's world
    const fixture = await TestSpace.open();
    const { simulation } = fixture;

    // leave the world at its start, its controllers acting once the space's replicas arrived
    const recorded = await Recording.read(simulation.telemetry);
    const opened = {
        now: simulation.clock.now(),
        lostRaces: recorded.count({ name: "destack.transaction.retries" }),
    };

    // serve and install, which wait only on tracked work and leave the world at its start
    const build = await fixtureBuild(
        ids.package,
        "2026.9.0",
        simulation.environment("test").crypto,
    );
    await fixture.serve();
    await fixture.install(build);

    expect({ opened, installed: simulation.clock.now() }).toEqual({
        opened: { now: START, lostRaces: 0 },
        installed: START,
    });
});
