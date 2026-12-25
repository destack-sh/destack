import { expect, onTestFinished, test } from "@destack/test";
import { type JsonValue, schema } from "@destack/schema";
import { TestDatabase } from "../test/database.ts";
import { defineTable, Table } from "../table/table.ts";
import { defineDatabase } from "../declare/database.ts";
import { boolean, type ColumnValue, integer, json, text, textEnum } from "../table/column.ts";
import { Order, type OrderKey } from "./order.ts";
import { defineRelations } from "./relation.ts";
import type { Row } from "../table/row.ts";
import { testSimulation } from "@destack/test/world";

/** The random orders per dialect. */
const ORDERS = 100;

/** Rows of a tree with nullable orderable columns and many ties. */
const sample = defineTable(
    "order_sample",
    {
        /** The row's key. */
        id: integer("id").primaryKey(),
        /** The scope. */
        scope: text("scope").notNull(),
        /** The row above in the tree. */
        parentId: integer("parent_id"),
        /** Text, with case, accents and astral characters. */
        name: text("name"),
        /** An integer. */
        rank: integer("rank"),
        /** A boolean. */
        isOpen: boolean("is_open"),
        /** An instant. */
        dueAt: integer("due_at"),
        /** A stage, which sorts in its declared order. */
        stage: textEnum("stage", ["later", "now", "done"]),
        /** The same kinds of values under keys of one JSON object, a key missing for a null. */
        extra: json("extra", schema.record(schema.string(), schema.json())).notNull(),
    },
    { tree: { id: "id", scope: "scope", parent: "parentId" } },
);

/** The values of each column. */
const VALUES: Readonly<Record<string, readonly JsonValue[]>> = {
    name: ["a", "B", "é", "😀", "￿", "", null],
    parentId: [0, 1, 2, null],
    rank: [-1, 0, 3, null],
    isOpen: [true, false, null],
    dueAt: [0, 1790244000123, null],
    stage: ["later", "now", "done", null],
};

/** The fields orders sort by: the columns, and the same values under keys of the JSON column. */
const FIELDS = [...Object.keys(VALUES), ...Object.keys(VALUES).map((name) => `extra.${name}`)];

/** Draw a seeded pseudo-random number. */
function random(seed: { value: number }): number {
    seed.value = (seed.value * 1_103_515_245 + 12_345) % 2_147_483_648;

    return seed.value / 2_147_483_648;
}

/** Pick one element at random. */
function pick<Value>(values: readonly Value[], seed: { value: number }): Value {
    const picked = values[Math.floor(random(seed) * values.length)];
    if (picked === undefined) {
        throw new RangeError("pick from at least one value");
    }

    return picked;
}

/** Draw a JSON object of present values by key. */
function extraOf(seed: { value: number }): Record<string, JsonValue> {
    const entries = Object.entries(VALUES).map(([name, values]): [string, JsonValue] => [
        name,
        pick(values, seed),
    ]);

    return Object.fromEntries(entries.filter(([, value]) => value !== null));
}

/** The database of the sample rows. */
const database = defineDatabase({
    name: "order",
    tables: [sample],
    relations: defineRelations({ sample }, () => ({})),
});

/** List the keys of some rows. */
function identify(rows: readonly Row[]): (ColumnValue | undefined)[] {
    return rows.map((row) => row["id"]);
}

test("sort and page alike", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const storage = await TestDatabase.create(database, { environment: world, isMigrated: true });
    onTestFinished(() => storage.close());
    const connection = storage.database;

    // insert rows that often sort equal
    const seed = { value: 11 };
    const rows = Array.from({ length: 50 }, (_, id) =>
        Table.decode(
            sample,
            Object.fromEntries([
                ["id", id],
                ["scope", "inbox"],
                ...Object.entries(VALUES).map(
                    ([name, values]) => [name, pick(values, seed)] as const,
                ),
                ["extra", extraOf(seed)],
            ]),
        ),
    );
    const untyped: Table = sample;
    await connection.upsert(untyped, rows);

    // sort by random keys and page after a random row
    for (let index = 0; index < ORDERS; index += 1) {
        const keys: OrderKey[] = Array.from({ length: 1 + Math.floor(random(seed) * 3) }, () => ({
            column: pick(FIELDS, seed),
            direction: pick(["asc", "desc"] as const, seed),
        }));
        const order = Order.complete(keys, sample);
        const sorted = rows.toSorted((left, right) => Order.compare(order, sample, left, right));
        const cursor = pick(sorted, seed);

        // match the SQL order and page
        const selected = await connection
            .select({ id: sample.id })
            .from(sample)
            .orderBy(...Order.render(order, sample));
        const following = await connection
            .select({ id: sample.id })
            .from(sample)
            .where(Order.after(order, sample, cursor))
            .orderBy(...Order.render(order, sample));
        const after = sorted.slice(sorted.indexOf(cursor) + 1);

        // read the first rows and the next ones by their ranges
        const limit = 1 + Math.floor(random(seed) * rows.length);
        const read = connection
            .select({ id: sample.id })
            .from(sample)
            .orderBy(...Order.render(order, sample))
            .limit(limit);
        const first = await read.within(Order.ranges(order, sample));
        const next = await read.within(Order.ranges(order, sample, cursor));
        const offset = Math.floor(random(seed) * rows.length);
        const skipped = await read.within(Order.ranges(order, sample)).offset(offset);
        const distinct = keys.filter(
            ({ column }, position) => keys.findIndex((key) => key.column === column) === position,
        );
        const relational = await connection.query.sample.findMany({
            orderBy: Object.fromEntries(distinct.map((key) => [key.column, key.direction])),
            limit,
        });
        expect({
            order,
            selected: identify(selected),
            following: identify(following),
            first: identify(first),
            next: identify(next),
            skipped: identify(skipped),
            found: identify(relational),
        }).toEqual({
            order,
            selected: identify(sorted),
            following: identify(after),
            first: identify(sorted.slice(0, limit)),
            next: identify(after.slice(0, limit)),
            skipped: identify(sorted.slice(offset, offset + limit)),
            found: identify(sorted.slice(0, limit)),
        });
    }
});
