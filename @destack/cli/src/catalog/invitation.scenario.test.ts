import { currentLogin, currentSpace } from "@destack/account/native";
import { Account } from "@destack/account/object";
import { schema } from "@destack/schema";
import { expect, test } from "@destack/test";
import { TestCli } from "../test/cli.ts";
import { HOME, TestWorld } from "@destack/machine/test";
import { DESKTOP_OBJECTS } from "@destack/desktop/object";
import * as scenarios from "@destack/machine/scenario";

/** The email of the person the owner shares a space with. */
const OTHER_EMAIL = "other@example.test";

/** A printed invitation's identifier. */
const Invited = schema.looseObject({ id: schema.string() });

test("share a space", async () => {
    // open the owner's home with a desk beside it, and sign a second person in on the computer
    const world = await TestWorld.open(scenarios.home, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner, { NO_COLOR: "1" });
    const { device } = terminal;
    await terminal.space("desk");
    const other = await terminal.computer.signIn(OTHER_EMAIL);

    // invite the person to the desk as an editor, acting as the owner
    await device.set(currentLogin, terminal.login.id);
    const words = ["--space", "desk", "share", OTHER_EMAIL, "--role", "editor", "--json"];
    const shared = await terminal.printed(words);
    expect([shared.code, shared.error]).toEqual([0, ""]);
    const invitation = Invited.parse(JSON.parse(shared.output));

    // act as the person in their home: list their spaces and invitations, accept, and list again
    await device.set(currentLogin, other.id);
    await device.set(currentSpace, Account.home(Account.personal(other.subject.id)));
    const before = await terminal.printed(["switch", "desk"]);
    const pending = await terminal.printed(["invited", "--json"]);
    const accepted = await terminal.printed(["accept", invitation.id]);
    const none = await terminal.printed(["invited"]);
    expect({
        shared: [shared.code, shared.error],
        pending: schema
            .array(Invited)
            .parse(JSON.parse(pending.output))
            .map((each) => each.id),
        accepted: [accepted.code, accepted.error],
        none: none.output,
        switched: [before.code, (await terminal.printed(["switch", "desk"])).output],
    }).toEqual({
        shared: [0, ""],
        pending: [invitation.id],
        accepted: [0, ""],
        none: "",
        switched: [1, `Switched  to space '${terminal.address("desk")}'\n`],
    });
});

test("list an invitation right after signing in", async () => {
    // share the owner's desk with an email nobody signed in with yet
    const world = await TestWorld.open(scenarios.home, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner, { NO_COLOR: "1" });
    const { device } = terminal;
    await terminal.space("desk");
    await device.set(currentLogin, terminal.login.id);
    const words = ["--space", "desk", "share", OTHER_EMAIL, "--role", "editor", "--json"];
    const invitation = Invited.parse(JSON.parse((await terminal.printed(words)).output));

    // sign the person in, then list their invitations at once
    const other = await terminal.computer.signIn(OTHER_EMAIL);
    await device.set(currentLogin, other.id);
    await device.set(currentSpace, Account.home(Account.personal(other.subject.id)));
    const pending = await terminal.printed(["invited", "--json"]);
    expect(
        schema
            .array(Invited)
            .parse(JSON.parse(pending.output))
            .map((each) => each.id),
    ).toEqual([invitation.id]);
});
