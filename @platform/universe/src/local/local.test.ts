import { join } from "node:path";
import { Command } from "@destack/machine/process";
import { expect, onTestFinished, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { LocalUniverse } from "./local.ts";

test("lay out main and scratch, refusing any other name", () => {
    const environment = testHost();
    const read = (arguments_: readonly string[]) => {
        const { name, database, flags, ports } = LocalUniverse.of(arguments_, environment);

        return { name, database, flags, ports };
    };

    const main = {
        universe: 4100,
        machine: 4101,
        machines: { eu: 4100, us: 4102 },
        publisher: 4103,
        distribution: 4104,
        database: 4105,
    };
    expect([read([]), read(["--universe", "main"]), read(["--universe", "scratch"])]).toEqual([
        { name: "main", database: "destack_main", flags: "", ports: main },
        { name: "main", database: "destack_main", flags: "", ports: main },
        {
            name: "scratch",
            database: "destack_scratch",
            flags: " --universe scratch",
            ports: {
                universe: 4110,
                machine: 4111,
                machines: { eu: 4110, us: 4112 },
                publisher: 4113,
                distribution: 4114,
                database: 4115,
            },
        },
    ]);
    expect(() => read(["--universe", "local"])).toThrow(
        new Error("local universe 'local' is unknown: use 'main' or 'scratch'"),
    );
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
