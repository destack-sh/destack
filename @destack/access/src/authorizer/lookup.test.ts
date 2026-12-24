import { asc, eq, Table } from "@destack/db";
import { ReadSet } from "@destack/db/database";
import { expect, onTestFinished, test } from "@destack/test";
import { Subject } from "@destack/sync";
import { Identifier, nth } from "@destack/schema";
import { AccessContext, accessRelationship, Caller, principal, Relationship } from "../index.ts";
import { group, item, node } from "../test/fixture.ts";
import { openFixture } from "../test/database.ts";

/** Reference a user in the universe. */
function user(id: string): Subject {
    return principal.user.reference("universe", id);
}

test("list users with a permission", async () => {
    const fixture = await openFixture();
    onTestFinished(() => fixture.close());
    const { database, authorizer } = fixture;
    const relate = (object: Relationship["object"], relation: string, subject: Subject) =>
        database.transaction(
            async (transaction) =>
                await transaction.insert(accessRelationship).values(
                    Table.completeRow(
                        accessRelationship,
                        Table.values(
                            accessRelationship,
                            Relationship.encode({
                                id: Identifier.create("relationship", fixture.environment),
                                object,
                                relation,
                                subject,
                                createdAt: 1,
                                expiresAt: null,
                            }),
                        ),
                    ),
                ),
        );

    // let a group, with carol and a nested group with dave, and every user view note a
    const outer = group.reference("personal", "outer");
    const nested = group.reference("personal", "nested");
    await relate(node.reference("personal", "a"), "viewer", { ...outer, relation: "member" });
    await relate(node.reference("personal", "a"), "viewer", principal.user.reference("*", "*"));
    await relate(outer, "member", user("carol"));
    await relate(outer, "member", { ...nested, relation: "member" });
    await relate(nested, "member", user("dave"));

    // list alice as owner and carol and dave through the groups, without the wildcard or b's viewers
    const readers = async (id: string) =>
        (
            await authorizer.subjects(
                database.snapshot(),
                node.permission("read"),
                node.reference("personal", id),
                {
                    packageId: principal.user.definition.packageId,
                    type: principal.user.definition.name,
                },
                1000,
                { limit: 10 },
            )
        )
            .map((subject) => subject.id)
            .toSorted();
    // walk note a's readers in pages of two in key order
    const page = (after?: string) =>
        authorizer.subjects(
            database.snapshot(),
            node.permission("read"),
            node.reference("personal", "a"),
            {
                packageId: principal.user.definition.packageId,
                type: principal.user.definition.name,
            },
            1000,
            { ...(after === undefined ? {} : { after }), limit: 2 },
        );
    const first = await page();
    const second = await page(Subject.key(nth(first, -1)));
    expect([first.map((subject) => subject.id), second.map((subject) => subject.id)]).toEqual([
        ["alice", "carol"],
        ["dave"],
    ]);
    expect([await readers("a"), await readers("b")]).toEqual([
        ["alice", "carol", "dave"],
        ["alice", "bob"],
    ]);
});

test("record only the objects that a decision reads", async () => {
    // check alice on note b, which is in note a
    const fixture = await openFixture();
    onTestFinished(() => fixture.close());
    const { database, authorizer } = fixture;
    const reads = new ReadSet();
    const snapshot = database.snapshot().recording(reads);
    const context = AccessContext.of(Caller.of(user("alice")), 1000);
    const access = await authorizer.resolve(database.snapshot(), "personal", context);
    await authorizer.checkRows(
        snapshot,
        node.permission("read"),
        access,
        await database.select().from(item).where(eq(item.id, "b")),
    );

    // touch each note, and a relationship on each
    const notes = await database.select().from(item).orderBy(asc(item.id));
    const touched = notes.map((note) => {
        const relationship = Table.completeRow(
            accessRelationship,
            Table.values(
                accessRelationship,
                Relationship.encode({
                    id: Identifier.create("relationship", fixture.environment),
                    object: node.reference(note.scope, note.id),
                    relation: "viewer",
                    subject: user("bob"),
                    createdAt: 1,
                    expiresAt: null,
                }),
            ),
        );

        return [
            note.id,
            reads.touches({ table: item, before: note, after: { ...note, row: 9 } }),
            reads.touches({ table: accessRelationship, before: null, after: relationship }),
        ];
    });
    expect(touched).toEqual([
        ["a", true, true],
        ["b", true, true],
        ["c", false, false],
        ["d", false, false],
    ]);
});
