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

test("read the commit of each app checkout", async () => {
    // keep a committed app, one without a commit, one without a repository and another publisher's
    const host = testHost();
    const { files } = host;
    const home = await files.makeTemporaryDirectory("destack-apps-");
    onTestFinished(() => files.remove(home, { recursive: true }));
    const environment = { ...host, host: { ...host.host, home } };
    const root = join(home, "Destack", "destack.app");
    const git = async (app: string, ...words: string[]) =>
        await Command.run(environment, ["git", "-C", join(root, app), ...words], {});
    for (const app of ["@bridge/ics", "@destack/contacts", "@destack/tasks", "@other/notes"]) {
        await files.mkdir(join(root, app), { recursive: true });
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

    // expect a commit for the committed app alone
    expect(await LocalUniverse.apps(environment)).toEqual([
        { name: "@bridge/ics", commit: undefined },
        { name: "@destack/contacts", commit: undefined },
        { name: "@destack/tasks", commit: output.trim() },
    ]);
});
