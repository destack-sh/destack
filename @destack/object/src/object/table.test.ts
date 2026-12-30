import { Expression, sql, TABLE } from "@destack/db";
import { expect, test, onTestFinished, refusal } from "@destack/test";
import { ObjectTable } from "./table.ts";
import { testSimulation, testEvents, serversOf } from "../test/index.ts";
import { type Call, RequestId, Scope } from "@destack/sync";
import {
    AccessContext,
    accessRelationship,
    Caller,
    none,
    accessRole,
    Role,
    Manager,
} from "@destack/access";
import { TestDatabase } from "@destack/db/test";
import { ResourceError } from "@destack/resource/error";
import { schema } from "@destack/schema";
import { testCallKey } from "@destack/object/test";
import { defineObject, field, ObjectPolicy, role, tablesOf } from "../index.ts";
import { openSpace, space, spacePrincipal } from "../test/space.ts";
import objectPackage from "../package.ts";
import { argument, plural, t } from "@destack/locale";
import { ObjectStore } from "../server/store.ts";

test("read removed fields by column", () => {
    // convert a label from a removed task kind and the kept title, and rename the old summary
    const label = Expression.case(
        Expression.column("taskKind"),
        [{ when: "bug", then: Expression.literal("Bug") }],
        Expression.column("title"),
    );
    const convert = { 2: { label, description: Expression.column("summary") } };
    const columns = { title: {}, label: {}, description: {} };

    // expect the removed field read by its snake-cased column and the rename left to the table's moves
    expect(ObjectTable.conversions({ convert }, columns)).toEqual({
        2: {
            label: Expression.case(
                Expression.column("task_kind"),
                [{ when: "bug", then: Expression.literal("Bug") }],
                Expression.column("title"),
            ),
        },
    });
});

/** The space the tiers live in. */
const spaceId = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-000000000001");

/** The options every release of a card has. */
const CARD = {
    name: "card",
    plural: "cards",
    scope: space,
    title: t`${plural(argument("count"), { one: "card", other: "cards" })}`,
    access: { permissions: ["read"] },
} as const;

/** The package at one release. */
const releaseOf = (version: string) => ({ package: { ...import.meta.destack.package, version } });

/** The conversion of the second release of a card. */
const label = Expression.column("note");

/** The releases of a card whose note is renamed twice, or renamed and then dropped. */
const CARDS = {
    note: defineObject(
        { ...CARD, fields: { note: field.string() } },
        () => ({}),
        releaseOf("2026.9.0"),
    ),
    label: defineObject(
        { ...CARD, fields: { label: field.string() }, convert: { 2: { label } } },
        () => ({}),
        releaseOf("2026.9.1"),
    ),
    caption: defineObject(
        {
            ...CARD,
            fields: { caption: field.string() },
            convert: { 2: { label }, 3: { caption: Expression.column("label") } },
        },
        () => ({}),
        releaseOf("2026.9.2"),
    ),
    size: defineObject(
        {
            ...CARD,
            fields: { size: field.string() },
            convert: { 2: { label }, 3: { size: Expression.literal("small") } },
        },
        () => ({}),
        releaseOf("2026.9.2"),
    ),
    changed: defineObject(
        {
            ...CARD,
            fields: { note: field.string(), caption: field.string() },
            convert: {
                2: { label, note: Expression.literal("New") },
                3: {
                    caption: Expression.coalesce(
                        Expression.column("label"),
                        Expression.literal("None"),
                    ),
                },
            },
        },
        () => ({}),
        releaseOf("2026.9.2"),
    ),
};

/** Open a database with a card of the first release. */
async function openCards() {
    // create the table
    const environment = testSimulation().environment("test");
    const opened = await TestDatabase.create([CARDS.note.table, accessRelationship], {
        environment,
        isMigrated: true,
    });
    onTestFinished(() => opened.close());

    // store the card
    const { database } = opened;
    const name = sql.relation(CARDS.note.table[TABLE].sqlName);
    await database.transaction(async (transaction) => {
        await transaction.run(
            sql`INSERT INTO ${name} (id, scope, note, created_at, updated_at)
                VALUES ('first', ${spaceId}, 'First', 1, 1)`,
        );
    });

    return { database, name };
}

test("refuse to read a dropped field after its source changed", async () => {
    // update over two releases, of which the first changes the note and its copy
    const { database, name } = await openCards();
    const update = database.migrate([CARDS.changed.table, accessRelationship], { scope: "test" });
    const detail = await update.then(String, (error: unknown) =>
        ResourceError.is(error, "PLAN_BLOCKED") ? error.data.problems : String(error),
    );

    // expect the reason, and the card as it was
    expect(detail).toEqual([
        {
            target: `table/${CARDS.note.table[TABLE].sqlName}/column/caption`,
            detail: "convert caption without label: an edition changes what label is read from",
        },
    ]);
    expect(await database.all(sql`SELECT note FROM ${name}`)).toEqual([{ note: "First" }]);
});

test.each([
    ["rename a field twice", ["label", "caption"], { caption: "First" }],
    ["rename a field over two releases", ["caption"], { caption: "First" }],
    ["drop a renamed field", ["label", "size"], { size: "small" }],
    ["drop a renamed field over two releases", ["size"], { size: "small" }],
] as const)("%s", async (_, releases, expected) => {
    // store a card at the first release
    const { database, name } = await openCards();

    // update it through each release
    for (const release of releases) {
        await database.migrate([CARDS[release].table, accessRelationship], { scope: "test" });
    }

    // expect its value under the last name
    const columns = sql.identifier(Object.keys(expected).join());
    expect(await database.all(sql`SELECT ${columns} FROM ${name}`)).toEqual([expected]);
});

/** The free tier, the same row in every database. */
const FREE = schema.identifier("tier").parse("tier-00000000-0000-7000-8000-000000000001");

/** Plan tiers, the free one predefined. */
const tier = defineObject(
    {
        name: "tier",
        plural: "tiers",
        title: t`${plural(argument("count"), { one: "tier", other: "tiers" })}`,
        scope: space,
        fields: { name: field.string() },
        predefined: [
            {
                id: FREE,
                createdAt: 0,
                createdBy: null,
                updatedAt: 0,
                updatedBy: null,
                revision: 1,
                labels: {},
                ...Manager.values(null),
                detachedAt: null,
                detachedFields: [],
                scope: spaceId,
                name: "free",
            },
        ],
        access: {
            permissions: { read: none(), manage: none() },
        },
    },
    (method) => ({
        list: method.list(),
        create: method.create({ permission: "manage" }),
        update: method.update({ permission: "manage", fields: ["name"] }),
        updateMany: method.updateMany({ permission: "manage", fields: ["name"], match: ["name"] }),
        delete: method.delete({ permission: "manage" }),
    }),
);

test("store predefined rows", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    // serve the tiers to their space
    const storage = await TestDatabase.create(
        tablesOf({
            packages: [objectPackage, { objects: { tier }, tables: [] }],
            follows: [],
            tables: [],
        }).tables,
        { environment: world, isMigrated: true },
    );
    onTestFinished(() => storage.close());
    await openSpace(storage.database, world, spaceId);
    const store = await ObjectStore.memory(space.reference(Scope.universe.id, spaceId), {
        chain: async () => undefined,
        environment: world,
        principal: spacePrincipal(spaceId),
        servers: serversOf([tier]),
        callKey: testCallKey,
        events: await testEvents(storage.database, world),
        origin: { package: tier.package },
    });
    const caller = AccessContext.of(Caller.of(spacePrincipal(spaceId)), world.clock.now());
    const mutate = (call: Call) =>
        refusal(store.mutate(caller, { id: RequestId.create(world), calls: [call] }));

    // list the free tier, then write it by identifier, by match and by a chosen identifier
    const { items } = await store.query(caller, tier.call("list", { spaceId }));
    const predefined = `cannot write tier '${FREE}': predefined`;
    expect({
        listed: items.map((item) => [item.id, item.name]),
        updated: await mutate(tier.call("update", { spaceId, id: FREE, name: "gratis" })),
        matched: await mutate(
            tier.call("updateMany", { spaceId, where: { name: "free" }, name: "gratis" }),
        ),
        deleted: await mutate(tier.call("delete", { spaceId, id: FREE })),
        created: await mutate(tier.call("create", { spaceId, id: FREE, name: "free" })),
    }).toEqual({
        listed: [[FREE, "free"]],
        updated: ["PRECONDITION_FAILED", "OBJECT_BLOCKED", predefined],
        matched: ["PRECONDITION_FAILED", "OBJECT_BLOCKED", predefined],
        deleted: ["PRECONDITION_FAILED", "OBJECT_BLOCKED", predefined],
        created: ["PRECONDITION_FAILED", "OBJECT_BLOCKED", predefined],
    });
});

test("predefine the share roles", () => {
    // read the roles' predefined rows, and declare roles with separate rows
    expect(role.predefined.map((row) => row["id"])).toEqual([
        Role.OWNER.id,
        Role.VIEWER.id,
        Role.COMMENTER.id,
        Role.EDITOR.id,
    ]);
    const mapping = ObjectPolicy.readMapping(accessRole);
    expect(() =>
        defineObject({
            name: "role",
            plural: "roles",
            title: t`${plural(argument("count"), { one: "role", other: "roles" })}`,
            mapping,
            predefined: [],
        }),
    ).toThrow(new TypeError("object 'role' over a foreign table cannot have 'predefined'"));
});
