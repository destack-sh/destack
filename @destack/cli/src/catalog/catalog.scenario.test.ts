import { expect, test } from "@destack/test";
import { TerminalFixture } from "../test/terminal.ts";
import { nth } from "@destack/schema";
import { Catalog } from "./catalog.ts";

test("serve nouns at the innermost store", async () => {
    // describe the stores of the device, the machine, the universe and the home
    const terminal = await TerminalFixture.open();
    const catalog = await terminal.wait(Catalog.describe(terminal.context("home")));
    const sourceOf = (word: string) => {
        const found = catalog.find(word);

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
    const described = await terminal.wait(Catalog.describe(terminal.context("home")));
    const listed = await terminal.wait(Catalog.read(terminal.context("home")));

    // list the files left in the cache
    const { files } = terminal.context("home").environment;
    const directory = files.join(terminal.device.home, "catalog");
    const referred = new Set([
        "listing",
        ...[...listed.descriptions.values()].flatMap((description) => [
            description.digest,
            ...description.packages.map((implementation) => implementation.build),
        ]),
    ]);
    const names = (await files.readDirectory(directory)).map((entry) => entry.name);

    expect({
        source: [described.source, listed.source],
        words: listed.nouns.map((noun) => noun.plural),
        stray: names.filter((name) => !referred.has(nth(name.split("."), 0))),
    }).toEqual({
        source: ["store", "listing"],
        words: described.nouns.map((noun) => noun.plural),
        stray: [],
    });
});
