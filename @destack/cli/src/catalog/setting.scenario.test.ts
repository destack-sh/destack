import { TerminalSize } from "@destack/environment";
import { schema } from "@destack/schema";
import { expect, test } from "@destack/test";
import { TestCli } from "../test/cli.ts";
import { HOME, TestWorld } from "@destack/machine/test";
import { DESKTOP_OBJECTS } from "@destack/desktop/object";
import * as scenarios from "@destack/machine/scenario";

/** Run a command line through this computer's device, returning what it prints. */
async function output(terminal: TestCli, words: readonly string[]): Promise<string> {
    const shown = await terminal.printed([...words, "--json"]);
    expect(shown.error).toBe("");

    return shown.output;
}

test("set and complete device settings", async () => {
    // complete the value of the autostart toggle and of the start address
    const world = await TestWorld.open(scenarios.home, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner);
    const toggle = await terminal.printed(["__complete", "setting", "autostart", "set", ""]);
    const completed = await terminal.printed(["__complete", "setting", "start", "set", ""]);

    // set the start address at the client, read it back, then reset it
    const address = "@example/home";
    const Shown = schema.looseObject({ value: schema.json(), state: schema.string() });
    const set = Shown.parse(
        JSON.parse(
            await output(terminal, ["setting", "start", "set", address, "--scope", "device"]),
        ),
    );
    const listed = schema
        .array(schema.looseObject({ name: schema.string(), value: schema.json() }))
        .parse(JSON.parse(await output(terminal, ["settings", "--scope", "device"])));
    await output(terminal, ["setting", "start", "reset", "--scope", "device"]);
    const reset = Shown.parse(
        JSON.parse(await output(terminal, ["setting", "start", "--scope", "device"])),
    );

    const flags = [
        "--scope\tWhere the value is placed: account, space or device",
        "--help\tShow help",
        "--json\tPrint JSON",
    ];
    expect({
        completed: [toggle.output, completed.output],
        set: [set.value, set.state],
        listed: listed.map((row) => [row.name, row.value]),
        reset: [reset.value, reset.state],
    }).toEqual({
        // offer both truth values for the toggle before its flags, and only flags for the address
        completed: [
            ["true\tvalue", "false\tvalue", ...flags, ""].join("\n"),
            [...flags, ""].join("\n"),
        ],
        // store the value in the client's local objects until reset to the default
        set: [address, "set"],
        listed: [["start", address]],
        reset: [null, "default"],
    });
});

test("show effective settings", async () => {
    const world = await TestWorld.open(scenarios.home, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner);
    const address = "@example/home";
    await output(terminal, ["setting", "start", "set", address, "--scope", "device"]);

    // read the effective value as JSON, on a terminal and through a pipe
    const Resolution = schema.looseObject({
        value: schema.json(),
        sources: schema.array(schema.looseObject({ kind: schema.string() })),
        overridden: schema.array(schema.looseObject({ kind: schema.string() })),
    });
    const resolved = Resolution.parse(JSON.parse(await output(terminal, ["setting", "start"])));
    const shown = await terminal.printed(["setting", "start"], { terminal: TerminalSize.VT100 });
    const piped = await terminal.printed(["setting", "start"]);

    // take the device's value over the default, naming both on a terminal
    expect({
        resolved: [
            resolved.value,
            resolved.sources.map((source) => source.kind),
            resolved.overridden.map((source) => source.kind),
        ],
        shown: shown.output,
        piped: piped.output,
    }).toEqual({
        resolved: [address, ["device"], ["default"]],
        shown: `${address}\n  from  device\n  over  default\n`,
        piped: `${address}\n`,
    });
});
