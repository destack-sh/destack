import { asc, eq, Table } from "@destack/db";
import { ReadSet } from "@destack/db/database";
import { expect, onTestFinished, test } from "@destack/test";
import { Subject } from "@destack/sync";
import { Identifier, nth } from "@destack/schema";
import {
    AccessContext,
    accessRelationship,
    Caller,
    Policy,
    principal,
    relation,
    Relationship,
    through,
} from "../index.ts";
import {
    account,
    group,
    item,
    mappings,
    module2,
    node,
    policies,
    rows,
    space,
} from "../test/fixture.ts";
import { openDatabase, openFixture } from "../test/database.ts";
import { Authorizer } from "./authorizer.ts";
import { TestAccess } from "../test/access.ts";

/** Reference a user in the universe. */
function user(id: string): Subject {
    return principal.user.reference("universe", id);
}

test("list users with a permission", async () => {
    const fixture = await openFixture();
    onTestFinished(() => fixture.close());
    const { database, authorizer } = fixture;
    const relate = (object: Relationship["object"], name: string, subject: Subject) =>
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
                                relation: name,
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

    // touch each note, of which the caller read b itself, and a relationship on each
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
        ["b", false, true],
        ["c", false, false],
        ["d", false, false],
    ]);
});

test("end a decision when a relationship it goes through expires", async () => {
    // file a sheet in alice's note a until 2000, both in one table
    const fixture = await openDatabase();
    onTestFinished(() => fixture.close());
    const { database, environment } = fixture;
    const sheet = new Policy(module2.package, {
        name: "sheet",
        attributes: {},
        relations: { owner: { subjects: [principal.user] }, note: { subjects: [node] } },
        permissions: { read: through("note", "read"), manage: relation("owner") },
        reserved: ["manage"],
        grantedBy: "manage",
    });
    const authorizer = new Authorizer(
        [...policies, sheet],
        [
            ...mappings,
            {
                policy: sheet,
                table: item,
                id: "id",
                scope: "scope",
                attributes: {},
                relations: { owner: { column: "owner", scope: "universe" } },
            },
        ],
        { partition: "universe" },
    );
    const scopes = new TestAccess(database, environment, "universe");
    await scopes.replicateScope(account.reference("universe", "account-1"), account);
    await scopes.replicateScope(space.reference("account-1", "personal"), space);
    await scopes.replicateScope(space.reference("account-1", "work"), space);
    await database.transaction(async (transaction) => {
        await transaction
            .insert(item)
            .values([...rows].map((row) => ({ ...row, owner: row.id === "a" ? "bob" : "alice" })));
        await transaction.insert(accessRelationship).values(
            Table.completeRow(
                accessRelationship,
                Table.values(
                    accessRelationship,
                    Relationship.encode({
                        id: Identifier.create("relationship", environment),
                        object: sheet.reference("personal", "c"),
                        relation: "note",
                        subject: node.reference("personal", "a"),
                        createdAt: 1,
                        expiresAt: 2000,
                    }),
                ),
            ),
        );
    });

    // let bob read the sheet until then
    const snapshot = database.snapshot();
    const read = sheet.permission("read");
    const stored = await database.select().from(item).where(eq(item.id, "c"));
    const decide = async (now: number) => {
        const context = AccessContext.of(Caller.of(user("bob")), now);
        const access = await authorizer.resolve(snapshot, "personal", context);

        return await authorizer.checkRows(snapshot, read, access, stored);
    };
    expect([await decide(1000), await decide(2000)]).toEqual([
        { permitted: new Set([0]), until: 2000 },
        { permitted: new Set() },
    ]);
});
