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
    const invite = await terminal.run([...words, "--json"]);
    expect([invite.code, invite.error]).toEqual([0, ""]);
    const invitation = Invitation.schema.parse(JSON.parse(invite.output));

    // check the owner's write and the invitee's read
    const own = await terminal.run(["space", "desk", "can", "write"]);
    const other = await terminal.run(["space", "desk", "can", "read", "--as", OTHER_EMAIL]);

    // sign the person up, then list their invitations, accept one, and list again
    const signUp = await terminal.signIn(SIGN_UP, OTHER_EMAIL, [], typed);
    const early = await terminal.run(["switch", "desk"]);
    const invitations = await terminal.run(INVITATIONS);
    const accept = await terminal.run(["user", "@me", "accept", "--invitation", invitation.id]);
    const after = await terminal.run(INVITATIONS);

    // check the invitee's write on the owner's desk by its address
    const desk = await terminal.run(["space", terminal.address("desk"), "can", "write"]);
    expect({
        own: [own.code, own.output],
        other: [other.code, other.output],
        signUp: [signUp.code, signUp.error],
        invitations: [invitations.code, invitations.error, invitationIds(invitations.output)],
        accept: [accept.code, accept.error],
        after: invitationIds(after.output),
        desk: [desk.code, desk.output, desk.error],
        switch: [early.code, (await terminal.run(["switch", "desk"])).output],
    }).toEqual({
        own: [
            0,
            [
                "yes  you can write space desk",
                `     ├─ ✓ owner on account ${world.owner.handle}`,
                `     ├─ ✓ owner role on account ${world.owner.handle}`,
                "     ├─ ✗ signed-in role on universe  the role does not grant it",
                `     └─ ✓ owner on user ${world.owner.email}`,
                "",
            ].join("\n"),
        ],
        other: [
            0,
            [
                `no  ${OTHER_EMAIL} cannot read space desk`,
                "others  have it as commenter, viewer, owner, machine, home, editor",
                "",
            ].join("\n"),
        ],
        signUp: [0, `Sent  a code to '${OTHER_EMAIL}'\n`],
        invitations: [0, "", [invitation.id]],
        accept: [0, ""],
        after: [],
        desk: [
            0,
            [
                `yes  you can write space ${terminal.address("desk")}`,
                "     ├─ ✓ editor",
                "     └─ ✗ signed-in role on universe  the role does not grant it",
                "",
            ].join("\n"),
            "",
        ],
        switch: [1, `Switched  to space '${terminal.address("desk")}'\n`],
    });
});
