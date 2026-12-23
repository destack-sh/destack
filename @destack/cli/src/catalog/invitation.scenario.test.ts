import { Invitation, principal, Role } from "@destack/access";
import { Scope } from "@destack/sync";
import { schema } from "@destack/schema";
import { expect, test } from "@destack/test";
import { TestCli } from "../test/cli.ts";
import { HOME, TestWorld } from "@destack/machine/test";
import { DESKTOP_OBJECTS } from "@destack/desktop/object";
import * as scenarios from "@destack/machine/scenario";

/** The email of the person the owner shares a space with. */
const OTHER_EMAIL = "other@example.test";

/** The emails of two people the owner shares an agent with at once. */
const VIEWER_EMAILS = ["third@example.test", "fourth@example.test"];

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

/** An agent identifier no account or organization holds. */
const UNKNOWN_AGENT = "agent-01a0f4c2-c400-712c-b0da-000000000000";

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
    const words = ["space", "desk", "invite", OTHER_EMAIL, "--role", "editor", "--json"];
    const invite = await terminal.run(words);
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
    const switched = await terminal.run(["switch", "desk"]);

    // leave it as the invitee, whose role the desk's account keeps
    const { object } = invitation.relationship;
    const leaving = ["relationships", "leave", "--input", JSON.stringify({ object }), "--json"];
    const leave = await terminal.run(leaving);
    const left = await terminal.run(["space", terminal.address("desk"), "can", "write"]);
    expect({
        own: [own.code, own.output],
        other: [other.code, other.output],
        signUp: [signUp.code, signUp.error],
        invitations: [invitations.code, invitations.error, invitationIds(invitations.output)],
        accept: [accept.code, accept.error],
        after: invitationIds(after.output),
        desk: [desk.code, desk.output, desk.error],
        switch: [early.code, switched.output, switched.error],
        leave: [leave.code, leave.error],
        left: [left.code, left.output, left.error],
    }).toEqual({
        own: [
            0,
            [
                "yes  you can write space desk",
                `     ├─ ✓ owner on account ${world.owner.handle}`,
                `     ├─ ✓ manage → Owner role on account ${world.owner.handle}`,
                "     ├─ ✗ manage → signed-in role on universe  the role does not grant it",
                `     ├─ ✓ owner on user ${world.owner.email}`,
                `     ├─ ✓ Owner role on account ${world.owner.handle}`,
                "     └─ ✗ signed-in role on universe  the role does not grant it",
                "",
            ].join("\n"),
        ],
        other: [
            0,
            [
                `no  ${OTHER_EMAIL} cannot read space desk`,
                "others  have it as owner, machine, home, Owner role, Viewer role, Commenter role, Editor role",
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
                "yes  you can write space desk",
                "     ├─ ✗ manage → Editor role  the role does not grant it",
                "     ├─ ✗ manage → signed-in role on universe  the role does not grant it",
                "     ├─ ✓ Editor role",
                "     └─ ✗ signed-in role on universe  the role does not grant it",
                "",
            ].join("\n"),
            "",
        ],
        switch: [1, `Switched  to space '${terminal.address("desk")}'\n`, ""],
        leave: [0, ""],
        left: [
            1,
            "",
            [
                `error  address '${terminal.address("desk")}' not found: no space, installation or object of that name`,
                "reason  @destack/account ADDRESS_NOT_FOUND",
                "",
            ].join("\n"),
        ],
    });
});

test("invite to the space in use", async () => {
    // give a predefined role on the space the command line acts in
    const world = await TestWorld.open(scenarios.home, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner, { NO_COLOR: "1" });
    await terminal.space("desk");
    const words = ["space", "desk", "invite", OTHER_EMAIL, "--role", "viewer", "--json"];
    const invite = await terminal.run(words);
    expect([invite.code, invite.error]).toEqual([0, ""]);

    // offer the role to the person by their email
    const { relationship } = Invitation.schema.parse(JSON.parse(invite.output));
    expect(relationship).toEqual({
        object: relationship.object,
        subject: principal.contact.reference(Scope.universe.id, `email:${OTHER_EMAIL}`),
        role: Role.VIEWER.id,
        expiresAt: null,
    });
});

test("create and share an agent", async () => {
    // create an agent in the owner's account, and list it
    const world = await TestWorld.open(scenarios.home, { localObjects: DESKTOP_OBJECTS });
    const terminal = await TestCli.open(await world.computer(HOME), world.owner, { NO_COLOR: "1" });
    const created = await terminal.run(["agent", "new", "--name", "Writer", "--json"]);
    const { id } = schema.looseObject({ id: schema.string() }).parse(JSON.parse(created.output));
    const listed = await terminal.run(["agents"]);

    // sign another person up at the universe
    const other = await world.universe.signIn(OTHER_EMAIL);
    const handle = `@${other.handle}`;

    // check who may act as it, then make the other person an editor
    const own = await terminal.run(["agent", id, "can", "impersonate"]);
    const before = await terminal.run(["agent", id, "can", "impersonate", "--as", handle]);
    const shared = await terminal.run(["agent", "Writer", "share", handle, "--role", "editor"]);
    const after = await terminal.run(["agent", id, "can", "impersonate", "--as", handle]);

    // share it with two people at once, as viewers by default
    const viewers = await terminal.run(["agent", "Writer", "share", ...VIEWER_EMAILS]);
    const reading = VIEWER_EMAILS.map((email) => ["agent", id, "can", "read", "--as", email]);
    const viewing = [];
    for (const words of reading) {
        viewing.push((await terminal.run(words)).output);
    }

    // stop sharing it with the first of them
    const [removed = ""] = VIEWER_EMAILS;
    const unshared = await terminal.run(["agent", "Writer", "unshare", removed]);
    const left = await terminal.run(["agent", id, "can", "read", "--as", removed]);

    // check the desk as the agent by its identifier, and as an unknown agent
    await terminal.space("desk");
    const reads = await terminal.run(["space", "desk", "can", "read", "--as", id]);
    const unknown = await terminal.run(["space", "desk", "can", "read", "--as", UNKNOWN_AGENT]);

    expect({
        created: [created.code, created.error],
        listed: [listed.code, listed.output],
        own: [own.code, own.output],
        before: [before.code, before.output],
        shared: [shared.code, shared.output, shared.error],
        viewers: [viewers.code, viewers.output, viewers.error],
        viewing,
        unshared: [unshared.code, unshared.output, unshared.error, left.output],
        after: [after.code, after.output],
        reads: [reads.code, reads.output],
        unknown: [unknown.code, unknown.error],
    }).toEqual({
        created: [0, ""],
        listed: [0, `Writer\t${id}\n`],
        own: [
            0,
            [
                "yes  you can impersonate agent Writer",
                `     ├─ ✓ owner on account ${world.owner.handle}`,
                `     ├─ ✓ manage → Owner role on account ${world.owner.handle}`,
                "     ├─ ✗ manage → signed-in role on universe  the role does not grant it",
                `     ├─ ✓ owner on user ${world.owner.email}`,
                `     ├─ ✓ write → Owner role on account ${world.owner.handle}`,
                "     ├─ ✗ write → signed-in role on universe  the role does not grant it",
                `     ├─ ✗ Owner role on account ${world.owner.handle}  the role does not grant it`,
                "     └─ ✗ signed-in role on universe  the role does not grant it",
                "",
            ].join("\n"),
        ],
        before: [
            0,
            [
                `no  ${handle} cannot impersonate agent Writer`,
                "     ├─ ✗ manage → signed-in role on universe  the role does not grant it",
                "     ├─ ✗ write → signed-in role on universe  the role does not grant it",
                "     └─ ✗ signed-in role on universe  the role does not grant it",
                "",
            ].join("\n"),
        ],
        shared: [0, `Done  share agent 'Writer' @${other.handle}\n`, ""],
        viewers: [
            0,
            VIEWER_EMAILS.map((email) => `Done  share agent 'Writer' ${email}\n`).join(""),
            "",
        ],
        viewing: VIEWER_EMAILS.map((email) =>
            [
                `yes  ${email} can read agent Writer`,
                "     ├─ ✗ manage → Viewer role  the role does not grant it",
                "     ├─ ✗ write → Viewer role  the role does not grant it",
                "     └─ ✓ Viewer role",
                "",
            ].join("\n"),
        ),
        unshared: [
            0,
            `Done  unshare agent 'Writer' ${VIEWER_EMAILS[0]}\n`,
            "",
            [
                `no  ${VIEWER_EMAILS[0]} cannot read agent Writer`,
                "others  have it as owner, Owner role, Viewer role, Commenter role, Editor role",
                "",
            ].join("\n"),
        ],
        after: [
            0,
            [
                `yes  ${handle} can impersonate agent Writer`,
                "     ├─ ✗ manage → Editor role  the role does not grant it",
                "     ├─ ✗ manage → signed-in role on universe  the role does not grant it",
                "     ├─ ✓ write → Editor role",
                "     ├─ ✗ write → signed-in role on universe  the role does not grant it",
                "     ├─ ✗ Editor role  the role does not grant it",
                "     └─ ✗ signed-in role on universe  the role does not grant it",
                "",
            ].join("\n"),
        ],
        reads: [
            0,
            [
                `no  ${id} cannot read space desk`,
                "     └─ ✗ all of",
                `        ├─ ✓ contained on account ${world.owner.handle}`,
                "        └─ ✗ any of",
                "",
            ].join("\n"),
        ],
        unknown: [2, `error  subject '${UNKNOWN_AGENT}' is invalid: not found\n`],
    });
});
