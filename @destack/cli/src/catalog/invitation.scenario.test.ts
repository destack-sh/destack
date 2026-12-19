import { Invitation } from "@destack/access";
import { schema } from "@destack/schema";
import { expect, test } from "@destack/test";
import { TestCli } from "../test/cli.ts";
import { HOME, TestWorld } from "@destack/machine/test";
import { DESKTOP_OBJECTS } from "@destack/desktop/object";
import * as scenarios from "@destack/machine/scenario";

/** The email of the person the owner shares a space with. */
const OTHER_EMAIL = "other@example.test";

/** The words signing the person up, in the test world's region. */
const SIGN_UP = [
    "login",
    "--email",
    OTHER_EMAIL,
    "--handle",
    "other",
    "--region",
    "eu",
    "--name",
    "Other",
];

/** The words listing the invitations to the person signed in. */
const INVITATIONS = ["user", "@me", "invitations", "--json"];

/** Read the identifiers of the invitations a list prints. */
function invitationIds(output: string): string[] {
    const { items } = schema
        .object({ items: schema.array(Invitation.schema) })
        .parse(JSON.parse(output));

    return items.map((each) => each.id);
}

/** Type the mailed code as it arrives. */
function typed(code: string): string {
    return code;
}

test("share a space", async () => {
    // invite a person to the owner's desk as an editor
    const world = await TestWorld.open(scenarios.home, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner, { NO_COLOR: "1" });
    await terminal.space("desk");
    const words = ["space", "desk", "invite", "--relation", "editor", "--subject", OTHER_EMAIL];
    const shared = await terminal.run([...words, "--json"]);
    expect([shared.code, shared.error]).toEqual([0, ""]);
    const invitation = Invitation.schema.parse(JSON.parse(shared.output));

    // check the owner's write and the invitee's read
    const own = await terminal.run(["space", "desk", "can", "write"]);
    const asked = await terminal.run(["space", "desk", "can", "read", "--as", OTHER_EMAIL]);

    // sign the person up, then list their invitations, accept one, and list again
    const signed = await terminal.signIn(SIGN_UP, OTHER_EMAIL, [], typed);
    const before = await terminal.run(["switch", "desk"]);
    const pending = await terminal.run(INVITATIONS);
    const accept = ["user", "@me", "accept", "--invitation", invitation.id];
    const accepted = await terminal.run(accept);
    const none = await terminal.run(INVITATIONS);
    expect({
        own: [own.code, own.output],
        asked: [asked.code, asked.output],
        signed: [signed.code, signed.error],
        pending: [pending.code, pending.error, invitationIds(pending.output)],
        accepted: [accepted.code, accepted.error],
        none: invitationIds(none.output),
        switched: [before.code, (await terminal.run(["switch", "desk"])).output],
    }).toEqual({
        own: [
            0,
            `yes  you can write space desk\nvia  space write / relation owner on account ${world.owner.account} enclosing it 5 more with --json\n`,
        ],
        asked: [0, `no  ${OTHER_EMAIL} cannot read space desk\n`],
        signed: [0, `Sent  a code to '${OTHER_EMAIL}'\n`],
        pending: [0, "", [invitation.id]],
        accepted: [0, ""],
        none: [],
        switched: [1, `Switched  to space '${terminal.address("desk")}'\n`],
    });
});
