import { expect, test } from "@destack/test";
import { TerminalFixture } from "../test/terminal.ts";
import { Discovery } from "./discovery.ts";

test("serve nouns at the innermost store", async () => {
    // describe the stores of the device, the machine, the universe and the home
    const terminal = await TerminalFixture.open();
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
    const terminal = await TerminalFixture.open();
    const described = await terminal.wait(Discovery.describe(terminal.context("home")));
    const listed = await terminal.wait(Discovery.read(terminal.context("home")));

    // read the descriptions the device stores
    const rows = await terminal.device.local.discovery.findMany({});

    expect({
        source: [described.source, listed.source],
        words: listed.entries.map((noun) => noun.plural),
        stores: Object.fromEntries(rows.map((row) => [row.store, row.description?.digest ?? null])),
    }).toEqual({
        source: ["store", "listing"],
        words: described.entries.map((noun) => noun.plural),
        // store each described store's digest, and the home without a registry as null
        stores: {
            device: described.descriptions.get("device")?.digest,
            machine: described.descriptions.get("machine")?.digest,
            universe: described.descriptions.get("universe")?.digest,
            registry: null,
            space: described.descriptions.get("space")?.digest,
        },
    });
});

test("describe each space once", async () => {
    // describe the home's stores, then read the desk, the home and the desk again
    const terminal = await TerminalFixture.open();
    await terminal.space("desk");
    await terminal.wait(Discovery.describe(terminal.context("home")));
    const reads: string[] = [];
    for (const space of ["desk", "home", "desk"]) {
        reads.push((await terminal.wait(Discovery.read(terminal.context(space)))).source);
    }

    // describe the desk once, then read each space from its listing
    expect(reads).toEqual(["store", "listing", "listing"]);
});
