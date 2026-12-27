import { TerminalSize } from "@destack/environment";
import { schema } from "@destack/schema";
import { SettingResolution } from "@destack/setting";
import { expect, test } from "@destack/test";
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

test("set and complete device settings", async () => {
    // complete the value of the autostart toggle and of the start address
    const world = await TestWorld.open(scenarios.home, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner);
    const toggle = await terminal.run(["__complete", "setting", "autostart", "set", ""]);
    const completed = await terminal.run(["__complete", "setting", "start", "set", ""]);

    // turn autostart off at the client, then reset it
    const setting = ["setting", "autostart"];
    const set = schema
        .json()
        .parse(
            JSON.parse(await output(terminal, [...setting, "set", "false", "--scope", "device"])),
        );
    await output(terminal, ["setting", "autostart", "reset", "--scope", "device"]);
    const reset = schema
        .json()
        .parse(JSON.parse(await output(terminal, [...setting, "--scope", "device"])));

    const flags = ["--scope\taccount, space, device", "--help\tShow help", "--json\tPrint JSON"];
    expect({
        completed: [toggle.output, completed.output],
        set,
        reset,
    }).toEqual({
        // offer both truth values for the toggle before its flags, and only flags for the address
        completed: [
            ["true\tvalue", "false\tvalue", ...flags, ""].join("\n"),
            [...flags, ""].join("\n"),
        ],
        // store the value in the client's local objects until reset to the default
        set: {
            package: "@destack/desktop",
            name: "autostart",
            scope: "device",
            value: false,
            state: "set",
        },
        reset: {
            package: "@destack/desktop",
            name: "autostart",
            scope: "device",
            value: true,
            state: "default",
        },
    });
});

test("show effective settings", async () => {
    const world = await TestWorld.open(scenarios.home, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner, { NO_COLOR: "1" });
    await output(terminal, ["setting", "autostart", "set", "false", "--scope", "device"]);

    // read the effective value as JSON, on a terminal and through a pipe
    const printed = schema
        .json()
        .parse(JSON.parse(await output(terminal, ["setting", "autostart"])));
    const resolved = SettingResolution.parse(printed);
    const shown = await terminal.run(["setting", "autostart"], {
        terminal: TerminalSize.VT100,
    });
    const piped = await terminal.run(["setting", "autostart"]);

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
        resolved: [false, ["device"], ["default"]],
        shown: "     Open at login   Off\n     From            This computer\n     Instead of      Default\n",
        piped: "false\n",
    });
});
