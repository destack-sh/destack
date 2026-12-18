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

test("refuse an app and a date the space does not know", async () => {
    // search for an unknown app, then an invalid date
    const world = await TestWorld.open(scenarios.home, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner);
    const space = terminal.address("home");
    const app = await terminal.printed(["--space", space, "search", "--app", "@example/none"]);
    const date = await terminal.printed(["--space", space, "search", "--since", "someday"]);

    // fail each with its usage error
    expect([app.code, app.error, date.code, date.error]).toEqual([
        2,
        "error  usage is invalid: app '@example/none' serves no objects in this space\n",
        2,
        "error  usage is invalid: date 'someday' is invalid\n",
    ]);
});
