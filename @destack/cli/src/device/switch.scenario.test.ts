import { SUDO_MILLISECONDS } from "@destack/account/authentication";
import { currentSpace } from "@destack/account/native";
import { schema } from "@destack/schema";
import { expect, test } from "@destack/test";
import { TestCli } from "../test/cli.ts";
import { HOME, TestWorld } from "@destack/machine/test";
import { DESKTOP_OBJECTS } from "@destack/desktop/server";
import * as scenarios from "@destack/machine/scenario";

/** A printed space's identifier. */
const Created = schema.looseObject({ id: schema.identifier("space") });

/** The printed installations: each one's name and scope. */
const Installed = schema.array(
    schema.looseObject({
        name: schema.string(),
        scope: schema.string(),
    }),
);

/** Write what whoami prints as JSON for the owner acting in a space. */
function whoami(terminal: TestCli, space: string | null): string {
    return JSON.stringify({ ...terminal.login, space });
}

test("switch and create spaces", async () => {
    // open the owner's home with a desk beside it
    const world = await TestWorld.open(scenarios.home, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner);
    const desk = await terminal.space("desk");
    const [deskAddress, homeAddress] = [terminal.address("desk"), terminal.address("home")];
    const missing = terminal.address("missing");
    const line = async (words: string[]) => {
        const { code, output, error } = await terminal.run(words);

        return { code, output: output.trim(), error: error.trim() };
    };

    // act in no space, switch to the desk, then give another space for one command line
    const lines = [
        await line(["whoami", "--json"]),
        await line(["switch", deskAddress]),
        await line(["whoami"]),
        await line(["--space", homeAddress, "whoami", "--json"]),
    ];

    // list the desk's installations by its address twice, counting the machine's locate calls
    const located = async (words: string[]) => {
        const before = terminal.calls("computer/locate");
        const printed = await line(words);

        return { ...printed, locates: terminal.calls("computer/locate") - before };
    };
    const described = await located([`--space=${deskAddress}`, "installations", "--json"]);
    const listed = await located([`--space=${deskAddress}`, "installations", "--json"]);
    const installations = Installed.parse(JSON.parse(listed.output))
        .filter((row) => row.scope === desk)
        .map((row) => row.name)
        .toSorted();

    // give spaces by name, and refuse missing spaces and values
    lines.push(
        await line(["switch", missing, "--json"]),
        await line(["--space", "notes", "whoami"]),
        await line(["--space", "desk", "whoami", "--json"]),
        await line(["--space", "home", "whoami", "--json"]),
        await line(["--space"]),
    );
    const setting = await terminal.device.setting(currentSpace);
    const spaces = await line(["switch"]);

    // create a space on this computer's machine, wait until it serves its Home, and switch to it
    const machine = terminal.computer.machine.id;
    const created = await line([
        "space",
        "create",
        "--name",
        "projects",
        "--title",
        "Projects",
        "--machine",
        machine,
        "--json",
    ]);
    await terminal.wait(terminal.computer.ready(Created.parse(JSON.parse(created.output)).id));
    const switched = await line(["switch", "projects"]);

    // sign the owner out, then ask who is signed in and list spaces
    const { device, login } = terminal;
    const discovered = async () => {
        const rows = await (
            await device.local()
        ).discovery.findMany({ where: { key: login.subject.id } });

        return new Set(rows.map((row) => row.store));
    };
    const discoveries = [await discovered()];
    await device.signOut(await device.row(login.id));
    discoveries.push(await discovered());
    const signedOut = [await line(["whoami", "--json"]), await line(["spaces"])];

    expect({
        lines,
        listed: [listed.code, listed.error, installations],
        locates: [described.locates, listed.locates],
        setting,
        spaces,
        created: [created.code, created.error],
        switched,
        discoveries,
        signedOut,
    }).toEqual({
        lines: [
            { code: 0, output: whoami(terminal, null), error: "" },
            { code: 0, output: `Switched to “${deskAddress}”`, error: "" },
            {
                code: 0,
                output: [
                    `name     ${login.name}`,
                    `user     ${login.subject.id}`,
                    `issuer   ${login.issuer}`,
                    "session  authenticated",
                    `space    ${deskAddress}`,
                ].join("\n"),
                error: "",
            },
            { code: 0, output: whoami(terminal, homeAddress), error: "" },
            {
                code: 1,
                output: "",
                error: JSON.stringify({
                    error: {
                        code: "NOT_FOUND",
                        reason: "@destack/account ADDRESS_NOT_FOUND",
                        message: `address '${missing}' not found: no space, installation or object of that name`,
                        causes: [],
                    },
                }),
            },
            {
                code: 1,
                output: "",
                error: "error  space 'notes' of yours not found\nreason  @destack/machine SPACE_NOT_FOUND",
            },
            { code: 0, output: whoami(terminal, deskAddress), error: "" },
            { code: 0, output: whoami(terminal, homeAddress), error: "" },
            { code: 2, output: "", error: "error  --space is invalid: takes a value" },
        ],
        listed: [
            0,
            "",
            ["connection", "forge", "home", "message", "notification", "observability", "vault"],
        ],
        // locate each space once per command: the desk and the registry's home, then the desk alone
        locates: [2, 1],
        // set the space switched to as this computer's setting, and list the spaces marking it
        setting: desk,
        spaces: {
            code: 0,
            output: [homeAddress, `* ${deskAddress}`, "  @example"].join("\n"),
            error: "",
        },
        created: [0, ""],
        switched: {
            code: 0,
            output: `Switched to “${terminal.address("projects")}”`,
            error: "",
        },
        // forget the descriptions of the person's stores at sign-out
        discoveries: [new Set(["universe", "registry"]), new Set()],
        signedOut: [
            {
                code: 4,
                output: "",
                error: JSON.stringify({
                    error: {
                        code: "UNAUTHORIZED",
                        message: "authentication required: sign in with destack login",
                        causes: [],
                        next: "destack login",
                    },
                }),
            },
            {
                code: 4,
                output: "",
                error: "error  authentication required: sign in with destack login\nnext  destack login",
            },
        ],
    });
});

test("act in DESTACK_SPACE", async () => {
    // act in the home by the variable
    const world = await TestWorld.open(scenarios.home, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner, {
        DESTACK_SPACE: "home",
    });
    const missing = terminal.address("missing");

    // ask who acts where without --space, then in a space --space gives instead
    const lines = [
        await terminal.run(["whoami", "--json"]),
        await terminal.run(["--space", missing, "whoami", "--json"]),
    ];

    // take the variable's space, which --space overrides
    expect(lines).toEqual([
        { code: 0, output: `${whoami(terminal, terminal.address("home"))}\n`, error: "" },
        {
            code: 1,
            output: "",
            error: `${JSON.stringify({ error: { code: "NOT_FOUND", reason: "@destack/account ADDRESS_NOT_FOUND", message: `address '${missing}' not found: no space, installation or object of that name`, causes: [] } })}\n`,
        },
    ]);
});

test("delete a space", async () => {
    // create a desk beside the owner's home
    const world = await TestWorld.open(scenarios.home, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner, { NO_COLOR: "1" });
    const desk = await terminal.space("desk");

    // delete it on an old sign-in, which opens the browser, and approve that at the universe
    await world.simulation.jump(world.simulation.clock.now() + SUDO_MILLISECONDS);
    const unconfirmed = await terminal.run(["space", desk, "delete", "--json"]);
    const deleting = terminal.start(["space", desk, "delete", "--yes", "--json"]);
    await world.simulation.until(() => terminal.links().length > 0, 60_000);
    const [page] = terminal.links();
    const back = await world.universe.approve(page ?? "", world.owner);
    // return the browser to the device's redirect, whose answer the simulated network may drop as it closes
    await terminal.computer.browse(new Request(back)).then(
        (answered) => answered.body?.cancel(),
        () => undefined,
    );
    const deleted = await deleting.result;

    // let the machine remove the space for good, then read it
    await world.simulation.idle();
    const read = await terminal.run(["space", desk, "--json"]);

    // refuse the delete at first, then remove the space for good with the stepped-up sign-in
    expect({
        unconfirmed: [unconfirmed.code, unconfirmed.error],
        deleted: [deleted.code, deleted.output, deleted.error],
        opened: terminal.links().length,
        read: [read.code, read.output, read.error],
    }).toEqual({
        // refuse the delete without --yes, as a controller removes the space for good
        unconfirmed: [
            1,
            `{"error":{"code":"PRECONDITION_FAILED","message":"cannot run 'delete' on '${desk}': confirm it with --yes","causes":[]}}\n`,
        ],
        deleted: [
            0,
            "{}\n",
            `Confirm in your browser that it is you\nOpening your browser ${page ?? ""}\n`,
        ],
        opened: 1,
        read: [
            1,
            "",
            `{"error":{"code":"NOT_FOUND","reason":"@destack/object OBJECT_NOT_FOUND","message":"space '${desk}' not found","causes":[]}}\n`,
        ],
    });
});
