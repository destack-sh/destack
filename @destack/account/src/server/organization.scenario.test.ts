import { agent } from "../object/agent.ts";
import accountPackage from "../package.ts";
import { Contact, accessRelationship, principal, Role, role } from "@destack/access";
import { and, eq } from "@destack/db";
import objectPackage from "@destack/object/package";
import { Identifier, present } from "@destack/schema";
import { Scope, Subject } from "@destack/sync";
import { expect, test, refusal, type Refusal } from "@destack/test";
import { account } from "../object/account.ts";
import { group } from "../object/group.ts";
import { MEMBERSHIPS, type Membership, organization } from "../object/organization.ts";
import { space } from "../object/space.ts";
import { TestAccount, TestDns, type TestPerson, OWNER_EMAIL } from "../test/index.ts";

/** Create an organization with one account as its founder, paying for it. */
async function foundOrganization(fixture: TestAccount, founder: TestPerson) {
    // create the organization with its account
    const created = await founder.client(accountPackage).organization.create({
        name: "Example",
        handle: "initech",
        regionId: "eu",
    });

    return { organizationId: created.id, accountId: created.payer };
}

/** List an organization's relationships through a membership relation, as a person reads them. */
async function memberships(person: TestPerson, organizationId: string) {
    const items = await person.client(objectPackage).relationship.findMany({
        scope: Scope.universe.id,
        where: { object: { id: organizationId }, relation: { in: [...MEMBERSHIPS] } },
    });

    return items;
}

/** Revoke a membership of an organization as a person. */
async function leave(person: TestPerson, id: string): Promise<void> {
    await person.client(objectPackage).relationship.delete({
        scope: Scope.universe.id,
        id,
    });
}

/** Report whether a person reads an organization. */
function readOrganization(person: TestPerson, organizationId: string): Promise<Refusal> {
    return refusal(person.client(accountPackage).organization.get({ id: organizationId }));
}

/** Report whether a person reads an organization, reads its account, and renames its account. */
async function access(person: TestPerson, organizationId: string, accountId: string) {
    const read = () =>
        person.client(accountPackage).account.get({ scope: organizationId, id: accountId });
    const rename = async () => {
        const current = await read();
        await person.client(accountPackage).account.update({
            scope: organizationId,
            id: accountId,
            revision: current.revision,
            name: current.name,
        });
    };

    return [
        await readOrganization(person, organizationId),
        await refusal(read()),
        await refusal(rename()),
    ];
}

/** List the groups whose members a group's member relation includes. */
async function nesting(fixture: TestAccount, groupId: string): Promise<string[]> {
    const rows = await fixture.storage.database
        .select({ id: accessRelationship.subjectId })
        .from(accessRelationship)
        .where(
            and(
                eq(accessRelationship.objectType, group.policy.definition.name),
                eq(accessRelationship.objectId, groupId),
                eq(accessRelationship.relation, "member"),
                eq(accessRelationship.subjectRelation, "member"),
            ),
        );

    return rows.map((row) => row.id);
}

test("grant member access", async () => {
    // add a person in each relation below owner, and revoke one more person's membership
    await using fixture = await TestAccount.open();
    const founder = await fixture.signIn("founder@example.com");
    const { organizationId, accountId } = await foundOrganization(fixture, founder);
    const relations: (readonly [string, Membership])[] = [
        ["administrator@example.com", "admin"],
        ["member@example.com", "member"],
        ["partner@example.com", "billing"],
        ["assistant@example.com", "guest"],
        ["person@example.com", "member"],
    ];
    const people: TestPerson[] = [];
    const joined: string[] = [];
    for (const [email, relation] of relations) {
        const person = await fixture.signIn(email);
        people.push(person);
        joined.push((await fixture.join(founder, person, organizationId, relation)).id);
    }
    await leave(founder, present(joined.at(-1), "the revoked membership"));

    // let administrators manage the account and members read it
    const accessed: Refusal[][] = [];
    for (const person of people) {
        accessed.push(await access(person, organizationId, accountId));
    }

    // conceal the account from people outside it and from the one who left, and the organization from the latter
    const hidden = ["NOT_FOUND", "OBJECT_NOT_FOUND", `account '${accountId}' not found`];
    expect(accessed).toEqual([
        ["done", "done", "done"],
        [
            "done",
            "done",
            [
                "FORBIDDEN",
                "PERMISSION_DENIED",
                `permission 'account.write' is forbidden: user 'universe/user-01996ab0-0000-7000-8000-00000000000f' cannot write account '${organizationId}/${accountId}'`,
            ],
        ],
        ["done", hidden, hidden],
        ["done", hidden, hidden],
        [
            ["NOT_FOUND", "OBJECT_NOT_FOUND", `organization '${organizationId}' not found`],
            hidden,
            hidden,
        ],
    ]);
});

test("open an organization's new space to its members", async () => {
    // add a member and a guest, then create a space in the organization's account
    await using fixture = await TestAccount.open();
    const founder = await fixture.signIn("founder@example.com");
    const { organizationId, accountId } = await foundOrganization(fixture, founder);
    const member = await fixture.signIn("member@example.com");
    const guest = await fixture.signIn("assistant@example.com");
    await fixture.join(founder, member, organizationId, "member");
    await fixture.join(founder, guest, organizationId, "guest");
    const { spaceId } = await fixture.place(
        founder,
        { id: accountId, handle: "initech" },
        Identifier.create("space", fixture.environment),
    );

    // let members read it, and keep it from guests until shared with them
    const reads = (person: TestPerson) =>
        refusal(person.client(accountPackage).space.get({ scope: accountId, id: spaceId }));
    const hidden = ["NOT_FOUND", "OBJECT_NOT_FOUND", `space '${spaceId}' not found`];
    expect([await reads(founder), await reads(member), await reads(guest)]).toEqual([
        "done",
        "done",
        hidden,
    ]);
});

test("give roles on an account's space", async () => {
    // give one person the administrator's relation, and another a role that reads and manages
    await using fixture = await TestAccount.open();
    const founder = await fixture.signIn("founder@example.com");
    const { organizationId, accountId } = await foundOrganization(fixture, founder);
    const administrator = await fixture.signIn("administrator@example.com");
    const manager = await fixture.signIn("manager@example.com");
    await fixture.join(founder, administrator, organizationId, "admin");
    const managing = await founder.client(objectPackage).role.create({
        scope: accountId,
        name: "Manager",
        permissions: [
            space.permission("read"),
            space.permission("manage"),
            space.permission("share"),
        ],
    });
    await founder.client(objectPackage).relationship.create({
        object: account.reference(organizationId, accountId),
        role: role.reference(accountId, managing.id),
        subject: manager.subject,
    });

    // group the manager
    const team = await founder
        .client(accountPackage)
        .group.create({ scope: organizationId, name: "Design" });
    await founder.client(objectPackage).relationship.create({
        object: group.reference(organizationId, team.id),
        relation: "member",
        subject: manager.subject,
    });

    // give each role on a space to another person, to the manager and to the group
    const { spaceId } = await fixture.place(
        founder,
        { id: accountId, handle: "initech" },
        Identifier.create("space", fixture.environment),
    );
    const friend = await fixture.signIn("friend@example.com");
    const subjects = [
        friend.subject,
        manager.subject,
        { ...principal.group.reference(organizationId, team.id), relation: "member" },
    ];
    const give = async (person: TestPerson) => {
        const outcomes: string[] = [];
        for (const given of [Role.VIEWER, Role.EDITOR, Role.OWNER]) {
            for (const subject of subjects) {
                const refused = await refusal(
                    person.client(objectPackage).relationship.touch({
                        object: space.reference(accountId, spaceId),
                        role: given,
                        subject,
                    }),
                );
                outcomes.push(typeof refused === "string" ? refused : refused[1]);
            }
        }

        return outcomes;
    };

    // expect the relation to give every role but the owner's, and the role to give none
    const denied = ["AUTHORITY_DENIED", "AUTHORITY_DENIED", "AUTHORITY_DENIED"];
    const owned = ["OWNER_DENIED", "OWNER_DENIED", "OWNER_DENIED"];
    const done = ["done", "done", "done"];
    expect({ manager: await give(manager), administrator: await give(administrator) }).toEqual({
        manager: [...denied, ...denied, ...owned],
        administrator: [...done, ...done, ...owned],
    });
});

test("change owners", async () => {
    // add an administrator and a member
    await using fixture = await TestAccount.open();
    let founder = await fixture.signIn("founder@example.com");
    const administrator = await fixture.signIn("administrator@example.com");
    const member = await fixture.signIn("member@example.com");
    const { organizationId } = await foundOrganization(fixture, founder);
    await fixture.join(founder, administrator, organizationId, "admin");
    await fixture.join(founder, member, organizationId, "member");
    const founding = present(
        (await memberships(founder, organizationId)).find(
            (entry) => entry.relation === "owner" && entry.subject.id === founder.id,
        ),
        "the founder's membership",
    );

    // refuse the administrator making the member an owner, inviting an owner and deleting the organization
    const own = (person: TestPerson, subject: Subject) =>
        person.client(objectPackage).relationship.create({
            object: organization.reference(Scope.universe.id, organizationId),
            relation: "owner",
            subject,
        });
    const refused = [
        await refusal(own(administrator, member.subject)),
        await refusal(
            administrator.client(objectPackage).invitation.create({
                object: organization.reference(Scope.universe.id, organizationId),
                relation: "owner",
                subject: Contact.subject(Contact.email(OWNER_EMAIL)),
            }),
        ),
        await refusal(
            administrator.client(accountPackage).organization.delete({
                id: organizationId,
            }),
        ),
    ];

    // refuse the elevated founder leaving as the last owner, then hand ownership to the member
    founder = await fixture.elevate(founder);
    expect([
        refused,
        await refusal(leave(founder, founding.id)),
        await refusal(own(founder, member.subject)),
        await refusal(leave(founder, founding.id)),
        await readOrganization(member, organizationId),
    ]).toEqual([
        [
            [
                "FORBIDDEN",
                "PERMISSION_DENIED",
                `permission 'organization.administer' is forbidden: user 'universe/user-01996ab0-0000-7000-8000-00000000000e' cannot administer organization 'universe/${organizationId}'`,
            ],
            [
                "FORBIDDEN",
                "PERMISSION_DENIED",
                `permission 'organization.administer' is forbidden: user 'universe/user-01996ab0-0000-7000-8000-00000000000e' cannot administer organization 'universe/${organizationId}'`,
            ],
            [
                "FORBIDDEN",
                "PERMISSION_DENIED",
                `permission 'organization.delete' is forbidden: user 'universe/user-01996ab0-0000-7000-8000-00000000000e' cannot delete organization 'universe/${organizationId}'`,
            ],
        ],
        [
            "PRECONDITION_FAILED",
            "RELATIONSHIP_BLOCKED",
            `cannot remove 'owner' of organization '${organizationId}': the last one`,
        ],
        "done",
        "done",
        "done",
    ]);
});

test("accept an invitation", async () => {
    // invite a signed-up person's email to the organization
    await using fixture = await TestAccount.open();
    const founder = await fixture.signIn("founder@example.com");
    const { organizationId } = await foundOrganization(fixture, founder);
    const invitee = await fixture.signIn("person@example.com");
    const object = organization.reference(Scope.universe.id, organizationId);
    const invited = await founder.client(objectPackage).invitation.create({
        object,
        relation: "member",
        subject: Contact.subject(Contact.email(invitee.email)),
    });

    // list it to the invitee, and accept it as them
    const listed = await invitee.client(accountPackage).user.invitations({ id: invitee.id });
    await invitee.client(objectPackage).invitation.accept({
        scope: Scope.universe.id,
        id: invited.id,
    });

    // add the invitee as a member, who reads the organization from then on
    const members = (await memberships(founder, organizationId))
        .filter((entry) => entry.subject.id !== founder.id)
        .map((entry) => [entry.relation, entry.subject.id]);
    expect([
        listed.items.map((entry) => entry.id),
        members,
        await readOrganization(invitee, organizationId),
    ]).toEqual([[invited.id], [["member", invitee.id]], "done"]);
});

test("serve accounts on verified domains", async () => {
    // claim a domain for the organization over a test DNS
    const dns = new TestDns();
    await using fixture = await TestAccount.open({ resolver: dns });
    const founder = await fixture.signIn("founder@example.com");
    const { organizationId, accountId } = await foundOrganization(fixture, founder);
    fixture.entitlement.allow(accountId, { kind: "resource", resource: "domain" });
    const claimed = await founder.client(accountPackage).domain.create({
        scope: organizationId,
        name: "example.com",
    });

    // verify it through its published challenge record
    dns.publish(claimed);
    await founder.client(accountPackage).domain.verify({
        scope: organizationId,
        id: claimed.id,
    });

    // serve the organization's account below it
    const served = await founder.client(accountPackage).hostname.create({
        accountId,
        name: "notes.example.com",
    });
    expect(served).toEqual({
        id: served.id,
        scope: accountId,
        name: "notes.example.com",
        revision: 1,
        labels: {},
        createdAt: fixture.clock.now(),
        createdBy: Subject.object(founder.subject),
        updatedAt: fixture.clock.now(),
        updatedBy: Subject.object(founder.subject),
        managerInstallationId: null,
        managerPackageId: null,
        managerName: null,
        managerObject: null,
        detachedAt: null,
        detachedFields: [],
    });
});

test("nest groups", async () => {
    // nest a team in one department and move it to another
    await using fixture = await TestAccount.open();
    const founder = await fixture.signIn("founder@example.com");
    const { organizationId } = await foundOrganization(fixture, founder);
    const create = (name: string, parentId?: string) =>
        founder.client(accountPackage).group.create({
            scope: organizationId,
            name,
            ...(parentId === undefined ? {} : { parent: { id: parentId } }),
        });
    const sales = await create("Sales");
    const support = await create("Support");
    const team = await create("Team", sales.id);
    const nested = [await nesting(fixture, sales.id), await nesting(fixture, support.id)];
    await founder.client(accountPackage).group.move({
        scope: organizationId,
        id: team.id,
        parent: { id: support.id },
    });
    const moved = [await nesting(fixture, sales.id), await nesting(fixture, support.id)];
    await founder.client(accountPackage).group.delete({
        scope: organizationId,
        id: team.id,
    });
    const removed = [await nesting(fixture, sales.id), await nesting(fixture, support.id)];
    expect([nested, moved, removed]).toEqual([
        [[team.id], []],
        [[], [team.id]],
        [[], []],
    ]);
});

test("share an agent", async () => {
    // create an organization's agent
    await using fixture = await TestAccount.open();
    const founder = await fixture.signIn("founder@example.com");
    const ada = await fixture.signIn("ada@example.com");
    const { organizationId } = await foundOrganization(fixture, founder);
    const created = await founder
        .client(accountPackage)
        .agent.create({ scope: organizationId, name: "Release Manager" });
    const listed = async (person: TestPerson) =>
        (await person.client(accountPackage).agent.findMany({ scope: organizationId })).map(
            (row) => row.name,
        );

    // list it as ada, then share it with her
    const before = await listed(ada);
    await founder.client(objectPackage).relationship.create({
        object: agent.reference(organizationId, created.id),
        role: Role.VIEWER,
        subject: ada.subject,
    });
    const after = await listed(ada);

    expect({ founder: await listed(founder), before, after }).toEqual({
        founder: ["Release Manager"],
        before: ["Release Manager"],
        after: ["Release Manager"],
    });
});

test("show principals' presentations, not their relationships", async () => {
    // create a group and an agent, and make bob a member of the group
    await using fixture = await TestAccount.open();
    const founder = await fixture.signIn("founder@example.com");
    const bob = await fixture.signIn("bob@example.com");
    const stranger = await fixture.signIn("stranger@example.com");
    const { organizationId } = await foundOrganization(fixture, founder);
    const design = await founder
        .client(accountPackage)
        .group.create({ scope: organizationId, name: "Design" });
    const manager = await founder
        .client(accountPackage)
        .agent.create({ scope: organizationId, name: "Release Manager" });
    await founder.client(objectPackage).relationship.create({
        object: { ...group.reference(organizationId, design.id) },
        relation: "member",
        subject: bob.subject,
    });

    // read each name and its relationships as a stranger
    const read = async (scope: string, id: string) =>
        (
            await stranger.client(objectPackage).relationship.findMany({
                scope,
                where: { object: { id } },
            })
        ).map((row) => row.relation);
    const names = [
        (await stranger.client(accountPackage).group.get({ scope: organizationId, id: design.id }))
            .name,
        (await stranger.client(accountPackage).agent.get({ scope: organizationId, id: manager.id }))
            .name,
    ];
    const relationships = [
        await read(organizationId, design.id),
        await read(organizationId, manager.id),
        await read(Scope.universe.id, Subject.object(bob.subject).id),
    ];

    expect({ names, relationships }).toEqual({
        names: ["Design", "Release Manager"],
        relationships: [["public"], ["public"], ["public"]],
    });
});
