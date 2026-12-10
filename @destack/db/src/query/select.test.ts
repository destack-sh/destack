import { expect, onTestFinished, test } from "@destack/test";
import * as schemas from "@destack/schema";
import { TestDatabase } from "../test/database.ts";
import {
    bigint,
    binary,
    boolean,
    identifier,
    integer,
    json,
    numeric,
    real,
    text,
    textEnum,
} from "../table/column.ts";
import { defineTable } from "../table/table.ts";
import { asc, count, eq, sql } from "../index.ts";
import { testSimulation } from "@destack/test/world";
import { changeTables, first, note } from "../log/test/fixture.ts";
import { TEST_SCOPE } from "../test/database.ts";

/** One column of every kind. */
const sample = defineTable("sample", {
    /** The sample identity. */
    id: identifier("id", "sample").primaryKey(),
    /** Text from a fixed set. */
    kind: textEnum("kind", ["plain", "rich"]).notNull(),
    /** A whole number. */
    count: integer("count").notNull(),
    /** A double. */
    ratio: real("ratio").notNull(),
    /** A flag. */
    isDone: boolean("is_done").notNull(),
    /** Structured data. */
    labels: json("labels", schemas.schema.array(schemas.schema.string())).notNull(),
    /** Bytes. */
    content: binary("content").notNull(),
    /** A whole number beyond double precision. */
    views: bigint("views").notNull(),
    /** An exact decimal. */
    price: numeric("price").notNull(),
    /** An instant. */
    editedAt: integer("edited_at").notNull(),
    /** A missing value. */
    note: text("note"),
});

/** Labels attached to samples. */
const tag = defineTable("tag", {
    /** The tag identity. */
    id: text("id").primaryKey(),
    /** The tagged sample. */
    sampleId: identifier("sample_id", "sample")
        .notNull()
        .references(() => sample.id),
    /** The label. */
    label: text("label").notNull(),
});

/** The identifier of a sample. */
const SampleId = schemas.schema.identifier("sample");

/** A sample with a value of every kind. */
const row = {
    id: SampleId.parse("sample-01996ab0-0000-7000-8000-000000000001"),
    kind: "rich" as const,
    count: -3,
    ratio: 0.25,
    isDone: true,
    labels: ["draft", "ünïcode"],
    content: new Uint8Array([0, 1, 254, 255]),
    views: 9_007_199_254_740_993n,
    price: "12.3400",
    editedAt: 1790244000123,
    note: null,
};

/** Open a migrated test database. */
async function open() {
    const storage = await TestDatabase.create([sample, tag], {
        environment: testSimulation().environment("test"),
        isMigrated: true,
    });
    onTestFinished(() => storage.close());

    return storage.database;
}

test("roundtrip every column kind", async () => {
    const database = await open();
    await database.insert(sample).values(row);

    expect(await database.select().from(sample)).toEqual([row]);
});

test("refuse foreign identifiers", async () => {
    // store a row, then rewrite its identifier past the column's validation
    const database = await open();
    await database.insert(sample).values(row);
    const other = "tag-01996ab0-0000-7000-8000-000000000001";
    await database.run(sql`UPDATE ${sample} SET id = ${other}`);

    // refuse reading it back as a sample identifier
    const refused = await database
        .select()
        .from(sample)
        .then(
            () => "read",
            (error: unknown) => (error instanceof Error ? error.message : "unknown"),
        );
    expect(refused).toBe(`the database returned '${other}' for a 'sample' identifier`);
});

test("key joins by table", async () => {
    const database = await open();
    const second = SampleId.parse("sample-01996ab0-0000-7000-8000-000000000002");
    await database.insert(sample).values([row, { ...row, id: second }]);
    await database.insert(tag).values({ id: "t", sampleId: row.id, label: "draft" });

    // join each sample with its tags and include untagged samples
    const rows = await database
        .select({ id: sample.id, tag })
        .from(sample)
        .leftJoin(tag, eq(tag.sampleId, sample.id))
        .orderBy(asc(sample.id));
    expect(rows).toEqual([
        { id: row.id, tag: { id: "t", sampleId: row.id, label: "draft" } },
        { id: second, tag: null },
    ]);
});

test("group by expression", async () => {
    const database = await open();
    const second = SampleId.parse("sample-01996ab0-0000-7000-8000-000000000002");
    const third = SampleId.parse("sample-01996ab0-0000-7000-8000-000000000003");
    await database
        .insert(sample)
        .values([row, { ...row, id: second }, { ...row, id: third, kind: "plain" }]);

    // group by a parameterized expression named in the selection
    const prefixed = sql`${"kind:"} || ${sample.kind}`.as("prefixed");
    const rows = await database
        .select({ prefixed, samples: count() })
        .from(sample)
        .groupBy(sql.identifier("prefixed"))
        .orderBy(asc(sql.identifier("prefixed")));

    expect(rows).toEqual([
        { prefixed: "kind:plain", samples: 1 },
        { prefixed: "kind:rich", samples: 2 },
    ]);
});

test("read rows with the head", async () => {
    // write three notes, titled against their insertion order
    const simulation = testSimulation();
    const storage = await TestDatabase.create(changeTables, {
        environment: simulation.environment("test"),
    });
    onTestFinished(() => storage.close());
    const { database } = storage;
    await database.migrate(changeTables, { scope: TEST_SCOPE });
    await database.transaction((transaction) =>
        transaction
            .insert(note)
            .values([
                { ...first, id: "a", title: "c" },
                { ...first, id: "b", title: "a" },
                { ...first, id: "c", title: "b" },
            ])
            .execute(),
    );
    const head = (await database.log.position()).sequence;

    // read the notes by title, and no notes, each with the head
    const query = database.select({ id: note.id }).from(note);
    const titled = await query.orderBy(note.title).withHead();
    const missing = await query.where(eq(note.id, "d")).withHead();
    expect([titled, missing].map(({ sequence, rows }) => ({ sequence, rows }))).toEqual([
        { sequence: head, rows: [{ id: "b" }, { id: "c" }, { id: "a" }] },
        { sequence: head, rows: [] },
    ]);
});
