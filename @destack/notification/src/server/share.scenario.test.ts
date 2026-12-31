import { Role } from "@destack/access";
import { group } from "@destack/account/object";
import accountPackage from "@destack/account/package";
import objectPackage from "@destack/object/package";
import { relationship, role } from "@destack/object";
import type { ObjectReference } from "@destack/sync";
import { and, eq, isNotNull } from "@destack/db";
import { present } from "@destack/schema";
import { expect, test } from "@destack/test";
import { notice } from "../object/index.ts";
import { document } from "../test/notes.ts";
import { type Person, TestNotification } from "../test/notification.ts";

test("follow shares in the person's home", async () => {
    // create three documents
    await using fixture = await TestNotification.open();
    const { spaceId } = fixture.scope;
    const create = (title: string) =>
        fixture.call("alice", document.call("create", { ...fixture.scope, title, body: [] }));
    const plan = await create("Launch plan");
    const notes = await create("Notes");
    const menu = await create("Menu");

    // add bob to a group of the account
    const { owner } = fixture.space;
    const team = await owner
        .client(accountPackage)
        .group.create({ scope: fixture.space.account, name: "Team" });
    const teamReference = group.reference(fixture.space.account, team.id);
    await owner.client(objectPackage).relationship.create({
        object: teamReference,
        relation: "member",
        subject: fixture.subject("bob"),
    });

    // share with bob twice and with the group once
    const share = (id: string, given: ObjectReference, subject = fixture.subject("bob")) =>
        fixture.call(
            "alice",
            relationship.call("create", {
                object: document.reference(spaceId, id),
                role: given,
                subject,
            }),
        );
    const first = await share(plan.id, Role.VIEWER);
    await share(notes.id, Role.COMMENTER);
    await share(menu.id, Role.EDITOR, { ...teamReference, relation: "member" });
    await fixture.simulation.idle();

    // read the shares in a person's home
    const titles = new Map<string, string>([plan, notes, menu].map(({ id, title }) => [id, title]));
    const shared = async (person: Person) => {
        const { database } = (await fixture.home(person)).space;
        const rows = await database
            .snapshot()
            .read(relationship.table)
            .findMany({ where: { object: { scope: spaceId }, roleId: { isNotNull: true } } });

        return rows
            .map(({ object, subject, roleId, createdBy }) =>
                [titles.get(object.id), subject.type, roleId, createdBy?.id].join(" "),
            )
            .toSorted((left, right) => left.localeCompare(right));
    };
    const given = { alice: await shared("alice"), bob: await shared("bob") };

    // end one of them
    await fixture.call("alice", relationship.call("delete", { scope: spaceId, id: first.id }));
    await fixture.simulation.idle();
    const alice = fixture.subject("alice").id;
    expect({ given, left: await shared("bob"), refusals: fixture.space.takeRefusals() }).toEqual({
        given: {
            alice: [],
            bob: [
                `Launch plan user ${Role.VIEWER.id} ${alice}`,
                `Menu group ${Role.EDITOR.id} ${alice}`,
                `Notes user ${Role.COMMENTER.id} ${alice}`,
            ],
        },
        left: [`Menu group ${Role.EDITOR.id} ${alice}`, `Notes user ${Role.COMMENTER.id} ${alice}`],
        refusals: [],
    });
});

test("follow a visitor's notices of shares", async () => {
    // create a role of the space, and leave bob without a role on it
    await using fixture = await TestNotification.open();
    const { spaceId } = fixture.scope;
    const { database } = fixture.space;
    await fixture.space.role("Reader", [document.permission("read")], []);
    const reader = present(
        await database
            .snapshot()
            .read(role.table)
            .findFirst({ where: { name: "Reader" } }),
        "the role 'Reader'",
    );
    const bob = fixture.subject("bob");
    const { table } = relationship;
    await database.transaction(
        async (transaction) =>
            await transaction
                .delete(table)
                .where(
                    and(
                        eq(table.objectId, spaceId),
                        eq(table.subjectId, bob.id),
                        isNotNull(table.roleId),
                    ),
                ),
    );

    // share a document by the space's role and one by a predefined role
    const roles = { Plan: role.reference(spaceId, reader.id), Notes: Role.VIEWER };
    for (const [title, given] of Object.entries(roles)) {
        const { id } = await fixture.call(
            "alice",
            document.call("create", { ...fixture.scope, title, body: [] }),
        );
        const object = document.reference(spaceId, id);
        await fixture.call(
            "alice",
            relationship.call("create", { object, role: given, subject: bob }),
        );
    }
    await fixture.simulation.idle();

    // expect both notices in bob's home, and the share by the predefined role
    const view = (await fixture.home("bob")).space.database.snapshot();
    const shares = await view.read(table).findMany({
        where: { object: { scope: spaceId }, roleId: { isNotNull: true } },
    });
    const notices = await view.read(notice.table).findMany({ where: { scope: spaceId } });
    expect({
        shares: shares.map(({ roleId }) => roleId),
        notices: notices.map(({ name }) => name),
        refusals: fixture.space.takeRefusals(),
    }).toEqual({ shares: [Role.VIEWER.id], notices: ["share", "share"], refusals: [] });
});
