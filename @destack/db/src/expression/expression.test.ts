import { asc } from "../sql/index.ts";
import { expect, onTestFinished, test } from "@destack/test";
import { TestDatabase } from "../test/database.ts";
import { defineTable } from "../table/table.ts";
import type { JsonValue } from "@destack/schema";
import { integer, json, real, text } from "../table/column.ts";
import { schema } from "@destack/schema";
import { Expression } from "./expression.ts";
import { testSimulation } from "@destack/test/world";

/** The random expressions per dialect. */
const EXPRESSIONS = 300;

/** Rows with a nullable column of each expression kind. */
const sample = defineTable("expression_sample", {
    /** The row's key. */
    id: integer("id").primaryKey(),
    /** An integer. */
    count: integer("count"),
    /** A real number. */
    ratio: real("ratio"),
    /** Text. */
    name: text("name"),
});

/** Rows with a JSON document and a text mode. */
const documents = defineTable("expression_document", {
    /** The row's key. */
    id: integer("id").primaryKey(),
    /** A JSON document. */
    data: json("data", schema.json()),
    /** Text. */
    mode: text("mode"),
});

/** The values of each column. */
const VALUES = {
    count: [-3, 0, 1, 7, 1_000_003, null],
    ratio: [-0.5, 0, 0.1, 3.25, null],
    name: ["a", "é", "", null],
} as const;

/** Read a JSON result back as a value, as SQLite returns it as text. */
function read(value: unknown): unknown {
    // parse SQLite's JSON text, and take PostgreSQL's values as they are
    if (TestDatabase.target() === "sqlite" && typeof value === "string") {
        const parsed: unknown = JSON.parse(value);

        return parsed;
    }

    return value;
}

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

/** Build a random nested numeric expression. */
function draw(seed: { value: number }, depth: number): Expression {
    // read or combine
    const choice = depth === 0 ? Math.floor(random(seed) * 2) : Math.floor(random(seed) * 8);
    if (choice === 0) {
        return Expression.column(pick(["count", "ratio"], seed));
    } else if (choice === 1) {
        return Expression.literal(pick([0, 2, -1.5, 0.1, null], seed));
    } else if (choice === 2) {
        return Expression.add(draw(seed, depth - 1), draw(seed, depth - 1));
    } else if (choice === 3) {
        return Expression.subtract(draw(seed, depth - 1), draw(seed, depth - 1));
    } else if (choice === 4) {
        return Expression.multiply(draw(seed, depth - 1), draw(seed, depth - 1));
    } else if (choice === 5) {
        return Expression.divide(draw(seed, depth - 1), draw(seed, depth - 1));
    } else if (choice === 6) {
        const starts = [-3, -0.5, 0, 0.1, 7, 1_000_003].filter(() => random(seed) < 0.6);

        return Expression.bucket(draw(seed, depth - 1), starts.length === 0 ? [1] : starts);
    }

    return Expression.coalesce(draw(seed, depth - 1), draw(seed, depth - 1));
}

test("compute random expressions alike", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const storage = await TestDatabase.create([sample], {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());

    // insert random rows
    const seed = { value: 11 };
    const rows = Array.from({ length: 30 }, (_, id) => ({
        id,
        count: pick(VALUES.count, seed),
        ratio: pick(VALUES.ratio, seed),
        name: pick(VALUES.name, seed),
    }));
    await storage.database.insert(sample).values(rows);

    // compute each expression in SQL and memory alike
    for (let index = 0; index < EXPRESSIONS; index += 1) {
        const drawn = draw(seed, 3);
        Expression.require(drawn, sample);
        const selected = await storage.database
            .select({ value: Expression.render(drawn, sample) })
            .from(sample)
            .orderBy(asc(sample.id));
        const computed = rows.map((row) => Expression.evaluate(drawn, row));
        expect([drawn, selected.map((row) => row.value)]).toEqual([drawn, computed]);
    }
});

test("refuse unordered bucket starts", () => {
    // require equal, descending and ascending starts
    const count = Expression.column("count");
    const refusal = "expression is invalid: buckets need ascending starts";
    expect(() => Expression.require(Expression.bucket(count, [1, 1]), sample)).toThrow(refusal);
    expect(() => Expression.require(Expression.bucket(count, [1, 3, 2]), sample)).toThrow(refusal);
    expect(() => Expression.require(Expression.bucket(count, [1, 2, 3]), sample)).not.toThrow();
});

test("take the first present text", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const storage = await TestDatabase.create([sample], {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    await storage.database.insert(sample).values([
        { id: 1, name: "a" },
        { id: 2, name: null },
    ]);

    // fall back to a literal
    const expression = Expression.coalesce(Expression.column("name"), Expression.literal("none"));
    Expression.require(expression, sample);
    const selected = await storage.database
        .select({ value: Expression.render(expression, sample) })
        .from(sample)
        .orderBy(asc(sample.id));
    expect(selected).toEqual([{ value: "a" }, { value: "none" }]);
});

test("split text alike", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const storage = await TestDatabase.create([sample], {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const names = ["ada@example.com", "a@b@c", "@example.com", "ada", "", null];
    const rows = names.map((name, id) => ({ id, name }));
    await storage.database.insert(sample).values(rows);

    // cut at the first separator, leaving text without one whole
    const expression = Expression.before(Expression.column("name"), "@");
    Expression.require(expression, sample);
    const selected = await storage.database
        .select({ value: Expression.render(expression, sample) })
        .from(sample)
        .orderBy(asc(sample.id));
    const computed = rows.map((row) => Expression.evaluate(expression, row));
    expect([selected.map((row) => row.value), computed]).toEqual([
        ["ada", "a", "", "ada", "", null],
        ["ada", "a", "", "ada", "", null],
    ]);
});

test("replace text alike", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const storage = await TestDatabase.create([sample], {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const names = ["space-1", "a space-space-b", "Space-1", "ada", "", null];
    const rows = names.map((name, id) => ({ id, name }));
    await storage.database.insert(sample).values(rows);

    // replace every occurrence by a text with a pattern of JavaScript
    const expression = Expression.replace(Expression.column("name"), "space-", "$&'");
    Expression.require(expression, sample);
    const selected = await storage.database
        .select({ value: Expression.render(expression, sample) })
        .from(sample)
        .orderBy(asc(sample.id));
    const computed = rows.map((row) => Expression.evaluate(expression, row));
    expect([selected.map((row) => row.value), computed]).toEqual([
        ["$&'1", "a $&'$&'b", "Space-1", "ada", "", null],
        ["$&'1", "a $&'$&'b", "Space-1", "ada", "", null],
    ]);
});

/** JSON documents covering objects, arrays, scalars, nesting and absence. */
const DOCUMENTS: readonly { readonly data: JsonValue; readonly mode: string | null }[] = [
    { data: { editor: { mode: "emacs", size: 12 }, tags: ["a"] }, mode: "emacs" },
    { data: { editor: { mode: "vim", size: 1.5 } }, mode: "vim" },
    { data: { editor: { mode: 3, size: "large" } }, mode: "standard" },
    { data: { editor: null }, mode: null },
    { data: ["editor"], mode: "é" },
    { data: "editor", mode: "" },
    { data: null, mode: "emacs" },
];

/** JSON expressions over the documents, each with its result per document. */
const JSON_EXPRESSIONS: readonly Expression[] = [
    Expression.path(Expression.column("data"), "editor", "mode"),
    Expression.scalar(Expression.path(Expression.column("data"), "editor", "mode"), "text"),
    Expression.scalar(Expression.path(Expression.column("data"), "editor", "size"), "real"),
    Expression.object({
        mode: Expression.case(
            Expression.scalar(Expression.path(Expression.column("data"), "editor", "mode"), "text"),
            [{ when: "emacs", then: Expression.literal("standard") }],
            Expression.scalar(Expression.path(Expression.column("data"), "editor", "mode"), "text"),
        ),
        size: Expression.path(Expression.column("data"), "editor", "size"),
        starred: Expression.json(false),
        tags: Expression.json(["b", { nested: true }]),
    }),
    Expression.case(
        Expression.column("mode"),
        [
            { when: "emacs", then: Expression.literal("standard") },
            { when: "vim", then: Expression.column("mode") },
        ],
        Expression.literal("other"),
    ),
    Expression.coalesce(
        Expression.scalar(Expression.path(Expression.column("data"), "editor", "mode"), "text"),
        Expression.column("mode"),
    ),
    Expression.object({ document: Expression.column("data"), mode: Expression.column("mode") }),
];

test("compute JSON alike", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const storage = await TestDatabase.create([documents], {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const rows = DOCUMENTS.map((document, id) => ({ id, ...document }));
    await storage.database.insert(documents).values(rows);

    // compare each expression's SQL results, JSON read back, with its memory results
    for (const expression of JSON_EXPRESSIONS) {
        const isJson = Expression.kind(expression, documents) === "json";
        const selected = await storage.database
            .select({ value: Expression.render(expression, documents) })
            .from(documents)
            .orderBy(asc(documents.id));
        const values = selected.map((row) => (isJson ? read(row.value) : row.value));
        const computed = rows.map((row) => Expression.evaluate(expression, row));
        expect([expression, values]).toEqual([expression, computed]);
    }
});

test("upgrade partial records", () => {
    // rename title to name in edition 2, and default a new limit in edition 3
    const conversions = {
        2: { name: Expression.column("title") },
        3: {
            limit: Expression.coalesce(Expression.column("limit"), Expression.literal(50)),
        },
    };
    const convert = (record: Record<string, JsonValue>, from: number) =>
        Expression.upgrade(conversions, record, from, 3);

    // convert full, partial and null records, and a record of the latest edition
    expect([
        convert({ title: "Plan" }, 1),
        convert({ id: "a" }, 1),
        convert({ title: null }, 1),
        convert({ name: "Plan", limit: 5 }, 3),
    ]).toEqual([
        { title: "Plan", name: "Plan", limit: 50 },
        { id: "a", limit: 50 },
        { title: null, name: null, limit: 50 },
        { name: "Plan", limit: 5 },
    ]);
});

test("leave out a partial record's fields without a given source", () => {
    // fill a size, read an alignment from a kind and rename a label
    const conversions = {
        2: {
            size: Expression.literal(8),
            align: Expression.case(
                Expression.column("kind"),
                [{ when: "note", then: Expression.literal("start") }],
                Expression.literal("center"),
            ),
            title: Expression.column("label"),
        },
    };
    const convert = (record: Record<string, JsonValue>, extent?: "whole" | "partial") =>
        Expression.upgrade(conversions, record, 1, 2, extent);

    // convert a whole record, then changes of the label and of the kind
    expect([
        convert({ label: "Plan" }),
        convert({ label: "Plan" }, "partial"),
        convert({ kind: "box" }, "partial"),
    ]).toEqual([
        { label: "Plan", size: 8, align: "center", title: "Plan" },
        { label: "Plan", title: "Plan" },
        { kind: "box", align: "center" },
    ]);
});
