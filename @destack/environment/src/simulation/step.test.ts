import { expect, test } from "@destack/test";
import { Simulation } from "./simulation.ts";
import { SimulationStep } from "./step.ts";
import { testSimulationOptions } from "@destack/test/world";

/** The start of the worlds, in UTC epoch milliseconds. */
const START = Date.UTC(2026, 9, 1);

/** A driver's step: fetch a path from one node to another. */
interface FetchStep {
    /** Fetch a path. */
    readonly fetch: string;
}

/** The seed the plays start from. */
const SEED = 7;

/** A simulation's steps around two fetches, the second across a partition. */
const STEPS: readonly (SimulationStep | FetchStep)[] = [
    { degrade: { delay: { least: 5, most: 15 } } },
    { fetch: "/first" },
    { wait: 60_000 },
    { partition: ["client", "server"] },
    { fetch: "/second" },
    { heal: [] },
    { jump: 3_600_000 },
];

/** Play steps from the seed, the simulation's own by the simulation and the fetches by hand. */
async function play(steps: readonly (SimulationStep | FetchStep)[]) {
    // serve each path back
    await using simulation = new Simulation({
        ...testSimulationOptions(),
        seed: SEED,
        start: START,
    });
    simulation.network.server("server").http({
        hostname: "server.test",
        port: 443,
        fetch: (request) => new Response(new URL(request.url).pathname),
    });
    const { network } = simulation.environment("client");

    // take each step, noting each fetch's answer
    const answers: string[] = [];
    for (const step of steps) {
        // take one of the simulation's own steps
        if (SimulationStep.is(step)) {
            await simulation.take(step);
        }
        // fetch by hand
        else {
            const answer = await simulation.wait(
                network
                    .fetch(new Request(`https://server.test${step.fetch}`))
                    .then((response) => response.text())
                    .catch((error: Error) => error.message),
            );
            answers.push(answer);
        }
    }

    return { answers, at: simulation.clock.now() - START, fingerprint: simulation.fingerprint };
}

test("replay steps from a seed", async () => {
    const [first, again] = [await play(STEPS), await play(STEPS)];

    // answer across the latency, refuse across the partition, and end after the run, the jump and both trips
    expect({ answers: first.answers, at: first.at, replayed: again.fingerprint }).toEqual({
        answers: ["/first", "fetch failed: client cannot reach server"],
        at: 3_660_015,
        replayed: first.fingerprint,
    });
});
