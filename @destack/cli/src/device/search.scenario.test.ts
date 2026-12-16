import { expect, test } from "@destack/test";
import { TestCli } from "../test/cli.ts";
import { HOME, TestWorld } from "@destack/machine/test";
import { DESKTOP_OBJECTS } from "@destack/desktop/object";
import * as scenarios from "@destack/machine/scenario";

test("search the space for the given text", async () => {
    // open the owner's home, then search it for a word nothing holds
    const world = await TestWorld.open(scenarios.home, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner);
    const printed = await terminal.printed([
        "--space",
        terminal.address("home"),
        "search",
        "tomato",
        "--json",
    ]);

    // search the given text, finding nothing, where an empty text lists recent objects
    expect([printed.code, JSON.parse(printed.output)]).toEqual([
        0,
        { text: "tomato", isCorrected: false, hits: [] },
    ]);
});
