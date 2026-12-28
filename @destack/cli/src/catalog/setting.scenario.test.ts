import { TerminalSize } from "@destack/environment";
import { BuildManifest } from "@destack/package/manifest";
import { schema } from "@destack/schema";
import { SettingResolution } from "@destack/setting";
import { expect, test } from "@destack/test";
import { TestCli } from "../test/cli.ts";
import { HOME, TestWorld } from "@destack/machine/test";
import { TestComputer, TestDistribution } from "@destack/machine/computer/test";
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

/** Read a setting's effective value and where it comes from, as the command line prints them. */
async function effective(terminal: TestCli, words: readonly string[]) {
    const printed = schema.json().parse(JSON.parse(await output(terminal, words)));
    const { value, sources } = SettingResolution.parse(printed);

    return { value, sources: sources.map((source) => source.kind) };
}

/** Set a setting to two values in turn, then reset it, reading it after each. */
async function change(
    terminal: TestCli,
    words: readonly string[],
    values: readonly [string, string],
) {
    // read what each command prints, and the effective value after it
    const states = [];
    for (const command of [["set", values[0]], ["set", values[1]], ["get"], ["reset"]]) {
        const scope = command[0] === "get" ? ["--scope", "account"] : [];
        const printed = await output(terminal, [...words, ...command, ...scope]);
        states.push(schema.json().parse(JSON.parse(printed)));
        states.push(await effective(terminal, words));
    }

    return states;
}

test("change a personal setting", async () => {
    // change a setting of Destack's own packages
    const world = await TestWorld.open(scenarios.home, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner);
    const words = ["setting", "space.aliases"];
    const states = await change(terminal, words, [
        '{"work":"@example/work"}',
        '{"club":"@example/club"}',
    ]);

    // replace the first value, then return to the default
    const shown = { package: "@destack/account", name: "space.aliases", scope: "account" };
    const work = { work: "@example/work" };
    const club = { club: "@example/club" };
    expect(states).toEqual([
        { ...shown, value: work, state: "set" },
        { value: work, sources: ["default", "value"] },
        { ...shown, value: club, state: "set" },
        { value: club, sources: ["default", "value"] },
        { ...shown, value: club, state: "set" },
        { value: club, sources: ["default", "value"] },
        { ...shown, value: {}, state: "default" },
        { value: {}, sources: ["default"] },
    ]);
});

/** Open a terminal acting in a space with the regional fixture installed. */
async function openRegional() {
    // install the fixture with the region it requires
    const world = await TestWorld.open(scenarios.home);
    const home = await world.computer(HOME);
    const { computer, login, space } = await TestComputer.serve(
        world,
        world.owner.account,
        "regional",
    );
    const build = await TestDistribution.fixture("regional");
    const { id } = BuildManifest.package(build.manifest);
    await home.publish(TestDistribution.imageOf("regional"));
    await computer.install(login.id, space, build, "regional", [
        { name: "region", mode: "set", value: "eu", edition: 1 },
    ]);
    const terminal = await TestCli.open(computer, world.owner);

    return { world, terminal, space, id };
}

test("change a space's setting", async () => {
    // move the region the space serves, then remove it
    const { world, terminal, space, id } = await openRegional();
    const words = ["--space", space, "setting", "region"];
    const before = await effective(terminal, words);
    const set = await output(terminal, [...words, "set", "us"]);
    const after = await effective(terminal, words);
    const reset = await output(terminal, [...words, "reset"]);
    const read = await output(terminal, [...words, "get", "--scope", "space"]);

    // stop the app at its missing region
    await world.simulation.idle();
    const failures = new Set(world.telemetry.take().map(({ message }) => message));

    // leave a required setting without a value
    const shown = { package: "@example/regional", name: "region", scope: "space" };
    const printed = [set, reset, read].map((text) => schema.json().parse(JSON.parse(text)));
    expect({ before, after, printed, failures: [...failures] }).toEqual({
        before: { value: "eu", sources: ["value"] },
        after: { value: "us", sources: ["value"] },
        printed: [
            { ...shown, value: "us", state: "set" },
            { ...shown, value: null, state: "unset" },
            { ...shown, value: null, state: "unset" },
        ],
        failures: [`cannot read setting '${id}/region': missing default and value`],
    });
});

test("change a personal setting of an app", async () => {
    // change a setting the installed app declares
    const { terminal, space } = await openRegional();
    const words = ["--space", space, "setting", "units"];
    const states = await change(terminal, words, ["imperial", "metric"]);

    // follow the person's value, then the app's default
    const shown = { package: "@example/regional", name: "units", scope: "account" };
    expect(states).toEqual([
        { ...shown, value: "imperial", state: "set" },
        { value: "imperial", sources: ["value"] },
        { ...shown, value: "metric", state: "set" },
        { value: "metric", sources: ["value"] },
        { ...shown, value: "metric", state: "set" },
        { value: "metric", sources: ["value"] },
        { ...shown, value: "metric", state: "default" },
        { value: "metric", sources: ["default"] },
    ]);
});
