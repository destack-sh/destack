import { window } from "@destack/desktop/object";
import { DesktopLock } from "@destack/desktop/workload";
import { schema } from "@destack/schema";
import { SpaceAddress, SpaceOrigin } from "@destack/account/address";
import { ViewAddress } from "@destack/view/declare";
import { expect, onTestFinished, test } from "@destack/test";
import { TestCli } from "../test/cli.ts";
import { HOME, TestWorld } from "@destack/machine/test";
import { DESKTOP_OBJECTS } from "@destack/desktop/server";
import * as scenarios from "@destack/machine/scenario";

/** Run a command line through this computer's device, returning what it prints. */
async function output(terminal: TestCli, words: readonly string[]): Promise<string> {
    const shown = await terminal.run([...words, "--json"]);
    expect(shown.error).toBe("");

    return shown.output;
}

test("open a link", async () => {
    const world = await TestWorld.open(scenarios.home, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner);
    const { device } = terminal;
    const link = "destack-local:@example/home/home/inbox";

    // open the link while a desktop runs
    await using desktop = await new DesktopLock(
        device.home,
        terminal.computer.environment,
    ).acquire();
    const answered = schema
        .object({ link: schema.string() })
        .parse(JSON.parse(await output(terminal, ["open", link])));

    // store it as a window row, which the desktop shows
    const windows = await device.objects({ window });
    onTestFinished(() => windows.$close());
    const rows = await windows.window.findMany();

    // expect one view window of the link, which no desktop observed yet
    expect({
        answered,
        windows: rows.map((row) => [row.link, row.kind, window.progress(row)]),
    }).toEqual({
        answered: { link },
        windows: [[link, "view", "waiting"]],
    });
});

test("open the space without a target", async () => {
    const world = await TestWorld.open(scenarios.home, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner);

    // open the space the terminal acts in while a desktop runs
    await using desktop = await new DesktopLock(
        terminal.device.home,
        terminal.computer.environment,
    ).acquire();
    const answered = await output(terminal, ["--space", "home", "open"]);
    expect(answered).toBe(`${JSON.stringify({ link: `destack-local:@${world.owner.handle}` })}\n`);
});

test("open an object", async () => {
    // create a card in the board installed in the owner's home
    const world = await TestWorld.open(scenarios.home, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner);
    await terminal.publish("board");
    await terminal.install("board", "work");
    const created = await terminal.run([
        "--space",
        "home",
        "card",
        "create",
        "--title",
        "Plans",
        "--json",
    ]);
    const { id } = schema.object({ id: schema.string() }).loose().parse(JSON.parse(created.output));

    // open the card while a desktop runs
    await using desktop = await new DesktopLock(
        terminal.device.home,
        terminal.computer.environment,
    ).acquire();
    const answered = await output(terminal, ["--space", "home", "open", id]);

    // read the windows the desktop shows, and the card's link: its address in the home
    const windows = await terminal.device.objects({ window });
    onTestFinished(() => windows.$close());
    const rows = await windows.window.findMany();
    const { handle } = SpaceAddress.origin(terminal.address("home"));
    const link = `destack-local:@${handle}/home/${id}`;

    // store one view window of the card's link, which no desktop observed yet
    expect({
        answered: schema.json().parse(JSON.parse(answered)),
        windows: rows.map((row) => [row.link, row.kind]),
    }).toEqual({
        answered: { link },
        windows: [[link, "view"]],
    });
});

test("open a view", async () => {
    // open Home's start in the shell of a work space of the owner's
    const world = await TestWorld.open(scenarios.home, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner);
    await terminal.space("work");
    const start = SpaceOrigin.format(SpaceAddress.origin(terminal.address("work")));
    const address = ViewAddress.of({
        space: terminal.address("work"),
        installation: "home",
        path: "/",
    });
    const link = `destack-local:${address}`;

    // open it in the browser
    const printed = await terminal.run(["open", link, "--browser", "--json"]);
    const [url = ""] = terminal.links();
    const launched = new URL(url);
    const shown = `${launched.origin}${launched.pathname}`;

    // open the page once, on the installation's origin with Home's launch token, which no output has
    expect({
        printed,
        opened: terminal.links().length,
        page: [launched.hostname, launched.pathname, [...launched.searchParams.keys()]],
    }).toEqual({
        printed: {
            code: 0,
            output: `${JSON.stringify({ url: shown })}\n`,
            error: `Opening your browser ${shown}\n`,
        },
        opened: 1,
        page: [`${start}.space.localhost`, "/home", ["token"]],
    });
});
