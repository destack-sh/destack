import { none } from "@destack/access";
import { space } from "@destack/account/object";
import type { Insert } from "@destack/db";
import { TestDatabase } from "@destack/db/test";
import { defineObject, field, nested } from "@destack/object";
import objectPackage from "@destack/object/package";
import { PackageVersion } from "@destack/package";
import { schema } from "@destack/schema";
import { expect, onTestFinished, test } from "@destack/test";
import { testSimulation } from "@destack/test/world";
import { record } from "./record.ts";

/** The space of the records. */
const SPACE = schema.identifier("space").parse("space-01996ab0-0000-7000-8000-000000000330");

/** The source of the records. */
const SOURCE = schema.identifier("source").parse("source-01996ab0-0000-7000-8000-000000000331");

/** The fields that both releases have. */
const { refusedReason: _refusedReason, ...FIELDS } = record.declared.fields;

/** The records of the release that stored the provider's sentences. */
const earlier = defineObject(
    {
        name: "record",
        plural: "records",
        title: record.declared.title,
        scope: space,
        fields: {
            ...FIELDS,
            refusedReason: field.string(schema.string().min(1)).optional(),
        },
        access: { permissions: { read: none(), write: none(), control: none() } },
        on: [{ trait: "authored" }],
        traits: [nested({ in: "any", add: "control", delete: "cascade" })],
    },
    () => ({}),
    { package: PackageVersion.parse({ ...record.package, version: "2026.11.0" }) },
);

/** The tables beside the records. */
const NEIGHBORS = Object.values(objectPackage.objects).map((each) => each.table);

test("drop the sentences of earlier refusals", async () => {
    // store a refused record and an equal one in the earlier release
    const environment = testSimulation().environment("space");
    const tables = [earlier.table, ...NEIGHBORS];
    const storage = await TestDatabase.create(tables, { environment, scope: SPACE });
    onTestFinished(() => storage.close());
    const { database } = storage;
    await database.migrate(tables, { scope: SPACE });
    const row = (key: string, refusedReason: string | null): Insert<typeof earlier.table> => ({
        id: earlier.generateId(environment),
        scope: SPACE,
        createdAt: 1,
        updatedAt: 1,
        parentPackageId: record.package.id,
        parentType: "source",
        parentId: SOURCE,
        sourceId: SOURCE,
        type: { packageId: record.package.id, name: "event" },
        key,
        refusedAt: refusedReason === null ? null : 1,
        refusedReason,
    });
    await database.transaction(
        async (transaction) =>
            await transaction
                .insert(earlier.table)
                .values([row("a", "You need to have writer access."), row("b", null)]),
    );

    // read them after an upgrade
    await database.migrate([record.table, ...NEIGHBORS], { scope: SPACE });
    const rows = await database.select().from(record.table).orderBy(record.table.key);
    expect(
        rows.map(({ key, refusedAt, refusedReason }) => [key, refusedAt, refusedReason]),
    ).toEqual([
        ["a", 1, null],
        ["b", null, null],
    ]);
});
