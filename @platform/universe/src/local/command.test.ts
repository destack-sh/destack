import type { Subprocess } from "@destack/environment";
import { SimulatedProcess } from "@destack/environment/simulation";
import { expect, onTestFinished, test } from "@destack/test";
import { testSimulation, testSimulationOptions } from "@destack/test/world";
import { universeLocal } from "./command.ts";
import { LocalUniverse } from "./local.ts";

/** Supervise a local universe whose workers exit as the test says. */
async function supervise() {
    // run in a home of its own
    const simulation = testSimulation();
    onTestFinished(() => simulation[Symbol.asyncDispose]());
    const world = simulation.environment("host");
    const home = await world.files.makeTemporaryDirectory("universes-");
    const process = new SimulatedProcess(
        {
            arguments: [],
            variables: {},
            workingDirectory: "/",
            id: 1,
            userId: 501,
            executable: "bun",
            script: "main.ts",
            runtime: { revision: "0".repeat(40), isStandalone: false },
        },
        world,
        testSimulationOptions().runtime,
    );
    const environment = { ...world, process, host: { ...world.host, home } };
    const universe = await LocalUniverse.of(["--universe", "watched"], environment);
    onTestFinished(() => world.files.remove(universe.directory, { recursive: true, force: true }));

    // start workers that exit once told or signaled, keeping their flags
    const workers: { readonly flags: readonly string[]; readonly exit: (code: number) => void }[] =
        [];
    process.spawn = (command) => {
        const { promise, resolve } = Promise.withResolvers<number>();
        // deliver the signal of a restart
        if (command[0] === "kill") {
            process.raise("SIGUSR1");
            resolve(0);
        }
        // start a worker
        else {
            workers.push({ flags: command.slice(command.indexOf("--worker") + 1), exit: resolve });
        }

        return {
            id: workers.length,
            stdin: new WritableStream(),
            stdout: new Blob([]).stream(),
            stderr: new Blob([]).stream(),
            exited: promise,
            signal: undefined,
            kill: () => resolve(0),
            output: async () => await Promise.reject(new Error("a worker's output is inherited")),
        } satisfies Subprocess;
    };

    // supervise it
    const supervising = universeLocal(environment, ["--universe", "watched"]);
    const until = (count: number) => simulation.until(() => workers.length === count, 60_000);
    await until(1);

    return { environment, process, simulation, supervising, universe, until, workers };
}

test("start each worker after the first without publishing", async () => {
    // end the first worker after it published, then restart the second
    const { process, simulation, supervising, until, workers } = await supervise();
    workers[0]?.exit(0);
    await until(2);
    process.raise("SIGUSR1");
    await until(3);
    process.raise("SIGINT");
    await simulation.wait(supervising);

    // publish with the first worker alone
    const flags = ["--universe", "watched"];
    expect(workers.map((worker) => worker.flags)).toEqual([
        flags,
        ["--restored", ...flags],
        ["--restored", ...flags],
    ]);
});
