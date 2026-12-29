import { join } from "node:path";
import { Command } from "@destack/machine/process";
import { expect, onTestFinished, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { testSimulation } from "@destack/test/world";
import { LocalUniverse } from "./local.ts";

test("take one port block per local universe on this computer", async () => {
    // run in a home of its own
    const simulation = testSimulation();
    onTestFinished(() => simulation[Symbol.asyncDispose]());
    const world = simulation.environment("host");
    const home = await world.files.makeTemporaryDirectory("universes-");
    const environment = { ...world, host: { ...world.host, home } };

    // open a named universe, the default one, another named one, then the first named one again
    const opened = [];
    for (const arguments_ of [
        ["--universe", "hot"],
        [],
        ["--universe", "cold"],
        ["--universe", "hot"],
    ]) {
        const universe = await LocalUniverse.of(arguments_, environment);
        opened.push(universe.ports.universe);
    }

    // take the default port, a new block per other universe, then the recorded block
    expect(opened).toEqual([4110, 4100, 4120, 4110]);
});

test("read the commit of each checkout", async () => {
    // create four checkouts, one with a commit
    const host = testHost();
    const { files } = host;
    const home = await files.makeTemporaryDirectory("destack-checkouts-");
    onTestFinished(() => files.remove(home, { recursive: true }));
    const environment = { ...host, host: { ...host.host, home } };
    const root = join(home, "Destack", "destack.app");
    const git = async (name: string, ...words: string[]) =>
        await Command.run(environment, ["git", "-C", join(root, name), ...words], {});
    for (const name of ["@bridge/ics", "@destack/contacts", "@destack/tasks", "@other/notes"]) {
        await files.mkdir(join(root, name), { recursive: true });
    }
    await git("@destack/contacts", "init", "--quiet");
    await git("@destack/tasks", "init", "--quiet");
    const identity = ["-c", "user.name=ada", "-c", "user.email=ada@example.test"];
    await git(
        "@destack/tasks",
        ...identity,
        "commit",
        "--quiet",
        "--allow-empty",
        "-m",
        "add tasks",
    );
    const { output } = await git("@destack/tasks", "rev-parse", "HEAD");

    // expect a commit for the committed checkout alone
    expect(await LocalUniverse.checkouts(environment)).toEqual([
        { name: "@bridge/ics", commit: undefined },
        { name: "@destack/contacts", commit: undefined },
        { name: "@destack/tasks", commit: output.trim() },
    ]);
});
