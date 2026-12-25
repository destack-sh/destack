import { join } from "node:path";
import type { Subprocess } from "@destack/environment";
import { SimulatedProcess } from "@destack/environment/simulation";
import { expect, onTestFinished, test } from "@destack/test";
import { testSimulation, testSimulationOptions } from "@destack/test/world";
import { desktopLocal, restartLocal, universeLocal } from "./command.ts";
import { LocalUniverse } from "./local.ts";

/** Supervise a local universe whose workers exit as the test says, after a start if one is left. */
async function supervise(run: typeof universeLocal = universeLocal, left?: string) {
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

    // leave the start of an earlier supervisor
    if (left !== undefined) {
        await world.files.mkdir(universe.directory, { recursive: true });
        await world.files.writeTextFile(join(universe.directory, "start.json"), left);
    }

    // supervise it
    const supervising = run(environment, ["--universe", "watched"]);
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

test("stay up after a failed worker until a restart", async () => {
    // fail a worker, then the one a restart starts
    const { environment, process, simulation, supervising, universe, until, workers } =
        await supervise();
    workers[0]?.exit(1);
    const failure = join(universe.directory, "start.json");
    await simulation.until(() => environment.files.exists(failure), 60_000);
    const restarted = restartLocal(environment, ["--universe", "watched"]).then(
        () => "served",
        (error: unknown) => String(error),
    );
    await until(2);
    workers[1]?.exit(2);
    const answer = await simulation.wait(restarted);

    // start again on another restart, and leave no record once stopped
    process.raise("SIGUSR1");
    await until(3);
    process.raise("SIGINT");
    await simulation.wait(supervising);
    expect([answer, await environment.files.exists(failure)]).toEqual([
        "Error: cannot wait for local universe 'local': its worker exited with code '2', its terminal says why",
        false,
    ]);
});

test("fail the desktop app with its own universe, past an earlier failure", async () => {
    // fail the first worker after an earlier supervisor left its failure
    const left = JSON.stringify({ message: "its worker exited with code '1'" });
    const { simulation, supervising, workers } = await supervise(desktopLocal, left);
    const ended = supervising.then(
        () => "stopped",
        (error: unknown) => String(error),
    );
    workers[0]?.exit(3);

    expect(await simulation.wait(ended)).toEqual(
        "Error: cannot wait for local universe 'local': its worker exited with code '3', its terminal says why",
    );
});
