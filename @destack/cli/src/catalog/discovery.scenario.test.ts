import { expect, test, vi } from "@destack/test";
import { MachineError } from "@destack/machine/error";
import { TestCli } from "../test/cli.ts";
import { Discovery } from "./discovery.ts";
import { HOME, TestWorld } from "@destack/machine/test";
import { DESKTOP_OBJECTS } from "@destack/desktop/server";
import * as scenarios from "@destack/machine/scenario";

test("serve nouns at the innermost store", async () => {
    // describe the stores of the device, the machine, the universe and the home
    const world = await TestWorld.open(scenarios.home, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner);
    const discovery = await terminal.wait(Discovery.describe(terminal.context("home")));
    const sourceOf = (word: string) => {
        const found = discovery.find(word);

        return found === undefined ? undefined : `${found.store}/${found.qualifier}`;
    };

    // take the account's types from the universe, the space's from its base packages, the device's and machine's from loopback
    expect(
        ["spaces", "users", "roles", "installations", "settings", "computers", "checkouts"].map(
            sourceOf,
        ),
    ).toEqual([
        "universe/account",
        "universe/account",
        "space/object",
        "space/installation",
        "space/setting",
        "device/machine",
        "machine/machine",
    ]);
});

test("read nouns as the last command listed them", async () => {
    // describe the stores, then read the listing
    const world = await TestWorld.open(scenarios.home, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner);
    const described = await terminal.wait(Discovery.describe(terminal.context("home")));
    const listed = await terminal.wait(Discovery.read(terminal.context("home")));

    // read the descriptions the device stores
    const rows = await (await terminal.device.local()).discovery.findMany({});

    expect({
        source: [described.source, listed.source],
        words: listed.entries.map((noun) => noun.plural),
        stores: Object.fromEntries(rows.map((row) => [row.store, row.description?.digest ?? null])),
    }).toEqual({
        source: ["store", "listing"],
        words: described.entries.map((noun) => noun.plural),
        // store each described store's digest
        stores: {
            device: described.descriptions.get("device")?.digest,
            machine: described.descriptions.get("machine")?.digest,
            universe: described.descriptions.get("universe")?.digest,
            registry: described.descriptions.get("registry")?.digest,
            space: described.descriptions.get("space")?.digest,
        },
    });
});

test("describe each space once", async () => {
    // describe the home's stores, then read the desk, the home and the desk again
    const world = await TestWorld.open(scenarios.home, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner);
    await terminal.space("desk");
    await terminal.wait(Discovery.describe(terminal.context("home")));
    const reads: string[] = [];
    for (const space of ["desk", "home", "desk"]) {
        reads.push((await terminal.wait(Discovery.read(terminal.context(space)))).source);
    }

    // describe the desk once, then read each space from its listing
    expect(reads).toEqual(["store", "listing", "listing"]);
});

test("list the commands on a computer nobody signed in on", async () => {
    // sign the owner out of a computer whose partition refuses until its machine enrolls
    const world = await TestWorld.open(scenarios.home, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner);
    await terminal.run(["logout"]);
    const enrolled = await terminal.run(["--help"]);
    const { loopback } = terminal.device;
    const connect = loopback.connection.bind(loopback);
    vi.spyOn(loopback, "connection").mockImplementation((path, scope, partition) => {
        if (partition !== undefined) {
            throw MachineError.unenrolled("storing checkouts");
        }

        return connect(path, scope);
    });

    // print the help, the first line a person runs
    const { version } = import.meta.destack.package;
    const page = {
        code: 0,
        error: "",
        output: [
            `     Destack   ${version}   Not signed in`,
            "",
            "     Account",
            "     login     Sign in or sign up",
            "     status    Show your account and computer",
            "     setting   Change settings",
            "",
            "     Package",
            "     new       Create a package",
            "     dev       Develop a package",
            "     test      Test a package",
            "     publish   Publish a package",
            "",
        ].join("\n"),
    };
    expect({ enrolled, refused: await terminal.run(["--help"]) }).toEqual({
        enrolled: page,
        refused: page,
    });
});

test("close every store's connection after the machine's partition refuses", async () => {
    // describe the stores while the machine's partition refuses its connection
    const world = await TestWorld.open(scenarios.home, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner);
    const context = terminal.context("home");
    const { loopback } = terminal.device;
    const connect = loopback.connection.bind(loopback);
    vi.spyOn(loopback, "connection").mockImplementation((path, scope, partition) => {
        if (partition !== undefined) {
            throw MachineError.unenrolled("storing checkouts");
        }

        return connect(path, scope);
    });
    const asked = vi.spyOn(context.cache, "connection");
    const described = terminal.wait(Discovery.describe(context));

    // refuse the command, following each connection it opened
    await expect(described).rejects.toThrow(MachineError.unenrolled("storing checkouts"));
    const opening = asked.mock.results.map(({ value }) => Promise.resolve(value));
    const settled = await terminal.wait(Promise.allSettled(opening));
    const closed = settled.flatMap((each) =>
        each.status === "fulfilled" ? [vi.spyOn(each.value, "close")] : [],
    );

    // close what the command opened
    await context[Symbol.asyncDispose]();
    await terminal.computer.world.simulation.idle();

    // expect each other store's connection closed once
    expect(closed.map((close) => close.mock.calls)).toEqual([
        [["the command finished"]],
        [["the command finished"]],
        [["the command finished"]],
        [["the command finished"]],
    ]);
});
