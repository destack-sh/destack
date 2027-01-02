import { join } from "node:path";
import type { Subprocess } from "@destack/environment";
import { SimulatedProcess } from "@destack/environment/simulation";
import { expect, onTestFinished, test } from "@destack/test";
import { testSimulation, testSimulationOptions } from "@destack/test/world";
import { checkLocal } from "./check.ts";
import { desktopLocal, publishLocal, resetLocal, restartLocal, universeLocal } from "./command.ts";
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
    const universe = LocalUniverse.of(["--universe", "scratch"], environment);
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
    const supervising = run(environment, ["--universe", "scratch"]);
    const until = (count: number) => simulation.until(() => workers.length === count, 60_000);
    await until(1);

    return { environment, process, simulation, supervising, universe, until, workers };
}

test("publish with the first worker and after a restart", async () => {
    // end the first worker after it published, restart the second, and end the third
    const { process, simulation, supervising, until, workers } = await supervise();
    workers[0]?.exit(0);
    await until(2);
    process.raise("SIGUSR1");
    await until(3);
    workers[2]?.exit(0);
    await until(4);
    process.raise("SIGINT");
    await simulation.wait(supervising);

    // serve the last publish with the second and the fourth worker
    const flags = ["--universe", "scratch"];
    expect(workers.map((worker) => worker.flags)).toEqual([
        flags,
        ["--restored", ...flags],
        flags,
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
    const restarted = restartLocal(environment, ["--universe", "scratch"]).then(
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
        "Error: cannot wait for local universe 'scratch': its worker exited with code '2', its terminal says why",
        false,
    ]);
});

test("start a worker again after it served", async () => {
    // kill a worker that served, which leaves its start
    const { environment, process, simulation, supervising, universe, until, workers } =
        await supervise();
    const serve = async () => await universe.recordStart({ manifest: "first", startedAt: 1 });
    await serve();
    await simulation.sleep(1000);
    workers[0]?.exit(137);
    await until(2);

    // fail one that served, which removes its start
    const second = await serve();
    await simulation.sleep(1000);
    await second[Symbol.asyncDispose]();
    workers[1]?.exit(1);
    await until(3);

    // restart one that served, which leaves its start
    await serve();
    process.raise("SIGUSR1");
    await until(4);

    // stay up after one that ends before it serves
    workers[3]?.exit(1);
    const failure = join(universe.directory, "start.json");
    await simulation.until(() => environment.files.exists(failure), 60_000);
    const recorded = await environment.files.readTextFile(failure);
    process.raise("SIGINT");
    await simulation.wait(supervising);

    // serve the last publish again, except after the restart
    const flags = ["--universe", "scratch"];
    const restored = ["--restored", ...flags];
    expect([workers.map((worker) => worker.flags), JSON.parse(recorded)]).toEqual([
        [flags, restored, restored, flags],
        { message: "its worker exited with code '1'" },
    ]);
});

test("print a failed publish", async () => {
    // run a publish that succeeds and one that fails
    const { process, simulation, supervising, universe } = await supervise();
    const published = [
        await universe.attempt("notes", async () => {}),
        await universe.attempt("the platform", () => Promise.reject(new Error("disk is full"))),
    ];
    process.raise("SIGINT");
    await simulation.wait(supervising);

    // expect the failure alone among the printed lines
    const printed = (await new Blob(process.stdout.chunks).text()).split("\n");
    expect({
        published,
        failed: printed.filter((line) => line.startsWith("failed")),
    }).toEqual({
        published: [true, false],
        failed: ["failed         | cannot publish the platform: disk is full"],
    });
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
        "Error: cannot wait for local universe 'scratch': its worker exited with code '3', its terminal says why",
    );
});

test("refuse to reset a protected universe, leaving its state", async () => {
    // write a file into each directory a reset drops
    const simulation = testSimulation();
    onTestFinished(() => simulation[Symbol.asyncDispose]());
    const environment = simulation.environment("host");
    const { files } = environment;
    const { directory, home } = LocalUniverse.of([], environment);
    const paths = ["universe", "machines", "snapshot"].map((name) =>
        join(directory, name, "state"),
    );
    paths.push(join(home.directory, "state"));
    for (const path of paths) {
        await files.mkdir(join(path, ".."), { recursive: true });
        await files.writeTextFile(path, "main");
    }

    // refuse before the database server, which this world does not run
    const refused = [];
    for (const flags of [[], ["--fresh"], ["--universe", "main"]]) {
        const answer = resetLocal(environment, flags).then(
            () => "reset",
            (error: unknown) => String(error),
        );
        refused.push(await answer);
    }
    const refusing =
        "local universe 'main' refuses 'reset': it is protected, use another --universe";
    expect(refused).toEqual(Array(3).fill(`Error: ${refusing}`));
    expect(await Promise.all(paths.map((path) => files.readTextFile(path)))).toEqual(
        paths.map(() => "main"),
    );
});

test("refuse to check a protected universe", async () => {
    // check main before anything is unpacked
    const environment = testSimulation().environment("host");
    await expect(checkLocal(environment, ["archive", "toolchain"])).rejects.toThrow(
        new Error("local universe 'main' refuses 'check': it is protected, use another --universe"),
    );
});

test("refuse a protected universe without its PostgreSQL server", async () => {
    // serve main in a home where its server never started
    const simulation = testSimulation();
    onTestFinished(() => simulation[Symbol.asyncDispose]());
    const environment = simulation.environment("host");
    const main = LocalUniverse.of([], environment);
    const serving = main.serve(new AbortController().signal, false);

    await expect(serving.next()).rejects.toThrow(
        new Error(
            "cannot reach the PostgreSQL server of 'main': run 'just postgres up main' first",
        ),
    );
});

test("refuse a second start of a universe", async () => {
    // start and reset a universe another process serves
    const { environment, process, simulation, supervising, universe } = await supervise();
    const log = join(universe.directory, "universe.log");
    await environment.files.writeTextFile(log, "served\n");
    const flags = ["--universe", "scratch"];
    const refused = [];
    for (const second of [universeLocal, desktopLocal, resetLocal]) {
        const answer = second(environment, flags).then(
            () => "started",
            (error: unknown) => String(error),
        );
        refused.push(await simulation.wait(answer));
    }

    // leave the log of the first
    expect(await environment.files.readTextFile(log)).toBe("served\n");

    // stop the first, which leaves the universe to another with an empty log
    process.raise("SIGINT");
    await simulation.wait(supervising);
    await using _supervision = await universe.supervise();
    expect(await environment.files.readTextFile(log)).toBe("");

    const checkout = join(import.meta.dirname, "../../../..");
    expect(refused).toEqual(
        Array(3).fill(
            `Error: cannot start local universe 'scratch': process 1 serves it from '${checkout}'`,
        ),
    );
});

test("refuse a publish from another checkout", async () => {
    // record that the serving process runs from another checkout
    const { environment, process, simulation, supervising, universe } = await supervise();
    const { files } = environment;
    const record = JSON.stringify({ pid: 1, checkout: "/engine" });
    await files.writeTextFile(join(universe.directory, "supervisor.json"), record);
    const before = (await files.readDirectory(universe.directory)).map(({ name }) => name);

    // refuse the publish, which writes nothing
    const refused = publishLocal(environment, ["--universe", "scratch"]).then(
        () => "published",
        (error: unknown) => String(error),
    );
    expect(await simulation.wait(refused)).toBe(
        "Error: cannot publish to local universe 'scratch': process '1' serves it from '/engine', publish from there or use another --universe",
    );
    const after = (await files.readDirectory(universe.directory)).map(({ name }) => name);
    expect(after).toEqual(before);

    // stop the serving process
    process.raise("SIGINT");
    await simulation.wait(supervising);
});

test("ignore the record of a supervisor that was killed", async () => {
    // leave a record without its process
    const simulation = testSimulation();
    onTestFinished(() => simulation[Symbol.asyncDispose]());
    const environment = simulation.environment("host");
    const universe = LocalUniverse.of(["--universe", "scratch"], environment);
    await environment.files.mkdir(universe.directory, { recursive: true });
    const record = JSON.stringify({ pid: 1, checkout: "/engine" });
    await environment.files.writeTextFile(join(universe.directory, "supervisor.json"), record);

    // refuse to signal it, and supervise in its place
    await expect(universe.restart()).rejects.toThrow(
        new Error("cannot restart local universe 'scratch': no process serves it"),
    );
    await using _supervision = await universe.supervise();
});
