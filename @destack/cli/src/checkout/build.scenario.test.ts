import { templatesHome } from "../test/home.ts";
import { join } from "node:path";
import { schema } from "@destack/schema";
import { expect, test } from "@destack/test";
import { TestCli } from "../test/cli.ts";
import { HOME, TestWorld } from "@destack/machine/test";
import { DESKTOP_OBJECTS } from "@destack/desktop/object";

/** A printed build's state. */
const Progress = schema.looseObject({ state: schema.string() });

/** A printed build's summary. */
const Summary = schema.looseObject({
    space: schema.string(),
    package: schema.looseObject({ name: schema.string() }),
});

test("build a checkout", async () => {
    // build the new package's checkout in the owner's home
    const world = await TestWorld.open(templatesHome, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner, { NO_COLOR: "1" });
    const directory = join(terminal.device.home, "notes");
    const name = `@${terminal.computer.world.owner.handle}/notes`;
    const made = await terminal.printed(["new", name, directory, "--template", "@example/starter"]);
    expect([made.code, made.error]).toEqual([0, ""]);
    const built = await terminal.printed(["--space", "home", "build", directory, "--json"]);
    expect([built.code, built.error]).toEqual([0, ""]);

    // show the build's states to its summary
    const lines = built.output.trim().split("\n");
    const summary = Summary.parse(JSON.parse(lines.at(-1) ?? ""));
    const states = lines.slice(0, -1).map((line) => Progress.parse(JSON.parse(line)).state);
    expect([built.code, built.error, states.at(-1), summary.package.name]).toEqual([
        0,
        "",
        "succeeded",
        name,
    ]);
});

test("build an organization's package", async () => {
    // make the organization's widget, whose repository the organization's home keeps
    const world = await TestWorld.open(templatesHome, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner, { NO_COLOR: "1" });
    const directory = join(terminal.device.home, "widget");
    const template = ["--template", "@example/starter"];
    const made = await terminal.printed(["new", "@example/widget", directory, ...template]);
    expect([made.code, made.error]).toEqual([0, ""]);

    // build it in the owner's home, which leases the repository at the organization's home
    const built = await terminal.printed(["--space", "home", "build", directory, "--json"]);
    const lines = built.output.trim().split("\n");
    const states = lines.slice(0, -1).map((line) => Progress.parse(JSON.parse(line)).state);
    const summary = Summary.parse(JSON.parse(lines.at(-1) ?? ""));

    // expect it built in the owner's home
    expect([built.code, built.error, states.at(-1), summary.package.name]).toEqual([
        0,
        "",
        "succeeded",
        "@example/widget",
    ]);
});
