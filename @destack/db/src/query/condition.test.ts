import { asc, Placeholder, sql } from "../sql/index.ts";
import { expect, onTestFinished, test, refusal } from "@destack/test";
import { TestDatabase } from "../test/database.ts";
import { defineTable, Table } from "../table/table.ts";
import { bigint, boolean, integer, json, real, text } from "../table/column.ts";
import { type JsonValue, schema } from "@destack/schema";
import { Condition, type Comparable, type Scalar } from "./condition.ts";
import { Predicate } from "./predicate.ts";
import { Namespace } from "./namespace.ts";
import { Order } from "./order.ts";
import { testSimulation } from "@destack/test/world";

/** The encoder of texts' UTF-8 bytes. */
const UTF8 = new TextEncoder();

/** The random conditions per dialect. */
const CONDITIONS = 400;

/** Rows with a nullable column of each comparable kind. */
const sample = defineTable("condition_sample", {
    /** The row's key. */
    id: integer("id").primaryKey(),
    /** Text, with case, accents and astral characters. */
    name: text("name"),
    /** An integer. */
    count: integer("count"),
    /** A real number. */
    ratio: real("ratio"),
    /** A boolean. */
    isOpen: boolean("is_open"),
    /** An exact integer beyond the safe range. */
    views: bigint("views"),
    /** An instant. */
    editedAt: integer("edited_at"),
    /** Values of the other columns by key, a null under its key or without one. */
    extra: json("extra", schema.record(schema.string(), schema.json())),
    /** A list of texts and numbers, empty, or missing. */
    tags: json("tags", schema.array(schema.union([schema.string(), schema.number()]))),
});

/** The literal values of each column. */
const VALUES: Readonly<Record<string, readonly Scalar[]>> = {
    name: ["a", "B", "b", "é", "z", "😀", "￿", "", "a%", "a_", "a\\b", null],
    count: [-2, 0, 1, 7, null],
    ratio: [-0.5, 0, 0.25, 3.5, null],
    isOpen: [true, false, null],
    views: ["-9007199254740993", "0", "9007199254740993", null],
    editedAt: [0, 1790244000123, 1790244000124, null],
};

/** The lists rows hold, a missing one among them. */
const LISTS: readonly (readonly (string | number)[] | null)[] = [
    [],
    ["a"],
    ["a", "b"],
    [1, "1"],
    [0],
    null,
];

/** The values drawn against the lists. */
const LISTED: readonly (string | number)[] = ["a", "b", "1", 1, 0];

/** The columns whose values the JSON column also holds by key: all but the exact integers. */
const KEYED = ["name", "count", "ratio", "isOpen", "editedAt"];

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

/** The text patterns matched against names: wildcards, case, accents and astral characters. */
const PATTERNS = [
    "a%",
    "%b",
    "_",
    "B",
    "%é%",
    "%😀",
    "%",
    "",
    "[a]%",
    "*",
    "a\\%",
    "a\\_",
    "a\\\\b",
];

/** The literal ends of names drawn against them, wildcards and escapes included. */
const ENDS = ["a", "b", "%", "_", "\\", "é", "😀", "a%"];

/** The character sets drawn against names. */
const CHARACTER_SETS = ["a-z", "a-zA-Z", "0-9a-f", "a-z._-", "-a", "Z-a"];

/** The numeric fields compared with each other. */
const NUMBERS = ["count", "ratio", "editedAt"] as const;

/** The pattern operators drawn against names. */
const PATTERN_OPERATORS = ["like", "ilike", "notLike", "notIlike"] as const;

/** Draw a JSON object of values by key, with another one in it or nothing. */
function extraOf(seed: { value: number }): Record<string, JsonValue> {
    const within: JsonValue = pick([keyedOf(seed), keyedOf(seed), null, "a"], seed);

    return { ...keyedOf(seed), ...(random(seed) < 0.2 ? {} : { within }) };
}

/** Draw a JSON object of values by key, a null at random under its key or without one. */
function keyedOf(seed: { value: number }): Record<string, JsonValue> {
    const entries = KEYED.map((name): [string, JsonValue] => [
        name,
        pick(VALUES[name] ?? [], seed),
    ]);

    return Object.fromEntries(entries.filter(([, value]) => value !== null || random(seed) < 0.5));
}

/** Name a column, or at random a key of the JSON column with the same kind of value. */
function fieldOf(column: string, seed: { value: number }): string {
    const path = pick(["extra", "extra.within"], seed);

    return KEYED.includes(column) && random(seed) < 0.5 ? `${path}.${column}` : column;
}

/** Build a random nested condition. */
function draw(seed: { value: number }, depth: number): Condition {
    // pick a field and its values, and a leaf at the bottom
    const [column, listed] = pick(Object.entries(VALUES), seed);
    const name = fieldOf(column, seed);
    const named = fieldOf("name", seed);
    const values = listed.filter((value): value is Comparable => value !== null);
    const choice = Math.floor(random(seed) * (depth === 0 ? 11 : 16));

    // compare with a value
    if (choice === 0) {
        const operator = pick(["eq", "ne", "lt", "lte", "gt", "gte"] as const, seed);

        return { [name]: { [operator]: pick(values, seed) } };
    }
    // list some values
    else if (choice === 1 || choice === 2) {
        const chosen = values.filter(() => random(seed) < 0.5);

        return { [name]: choice === 1 ? { in: chosen } : { notIn: chosen } };
    }
    // test for null
    else if (choice === 3) {
        return { [name]: { isNull: true } };
    }
    // test for a value
    else if (choice === 4) {
        return { [name]: { isNotNull: true } };
    }
    // match a pattern
    else if (choice === 5) {
        return { [named]: { [pick(PATTERN_OPERATORS, seed)]: pick(PATTERNS, seed) } };
    }
    // compare with another field
    else if (choice === 6) {
        const operator = pick(["eq", "ne", "lt", "lte", "gt", "gte"] as const, seed);

        return { [pick(NUMBERS, seed)]: { [operator]: { field: pick(NUMBERS, seed) } } };
    }
    // compare a length
    else if (choice === 7) {
        const operator = pick(["eq", "gt", "lte"] as const, seed);

        return { [named]: { length: { [operator]: Math.floor(random(seed) * 3) } } };
    }
    // match a start or an end
    else if (choice === 8) {
        return { [named]: { [pick(["startsWith", "endsWith"] as const, seed)]: pick(ENDS, seed) } };
    }
    // match a character set
    else if (choice === 9) {
        return { [named]: { characters: pick(CHARACTER_SETS, seed) } };
    }
    // match a list with a value
    else if (choice === 10) {
        return { tags: { has: pick(LISTED, seed) } };
    }
    // combine operators on one field
    else if (choice === 11) {
        const operator = pick(["eq", "gte"] as const, seed);

        return { [name]: { OR: [{ isNull: true }, { NOT: { [operator]: pick(values, seed) } }] } };
    } else if (choice === 12) {
        return { [name]: { AND: [{ isNotNull: true }, { ne: pick(values, seed) }] } };
    }
    // combine conditions
    else if (choice === 13) {
        return { AND: [draw(seed, depth - 1), draw(seed, depth - 1)] };
    } else if (choice === 14) {
        return { OR: [draw(seed, depth - 1), draw(seed, depth - 1)] };
    }
    // negate a condition
    else {
        return { NOT: draw(seed, depth - 1) };
    }
}

test("decide random conditions alike", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const storage = await TestDatabase.create([sample], {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    const database = storage.database;

    // insert every combination of a few values, read from their JSON form
    const seed = { value: 7 };
    const rows = Array.from({ length: 60 }, (_, id) =>
        Table.decode(
            sample,
            Object.fromEntries<JsonValue>([
                ["id", id],
                ...Object.entries(VALUES).map(
                    ([name, values]) => [name, pick(values, seed)] as const,
                ),
                ["extra", extraOf(seed)],
                ["tags", pick(LISTS, seed)],
            ]),
        ),
    );
    const untyped: Table = sample;
    await database.upsert(untyped, rows);

    // match each condition in SQL and memory alike
    for (let index = 0; index < CONDITIONS; index += 1) {
        const drawn = draw(seed, 3);
        const predicate = Condition.resolve(drawn, Namespace.fields(sample));
        const selected = await database
            .select({ id: sample.id })
            .from(sample)
            .where(Predicate.render(predicate, Predicate.bind(sample)))
            .orderBy(asc(sample.id));
        const match = Predicate.compile(predicate, sample);
        const matched = rows.filter((row) => Predicate.matches(match, row));
        expect([drawn, selected.map((row) => row.id)]).toEqual([
            drawn,
            matched.map((row) => row["id"]),
        ]);
    }
});

test("escape pattern wildcards", async () => {
    // match literal wildcards and backslashes only where escaped
    expect([namesLike("a\\%"), namesLike("a%"), namesLike("a\\_"), namesLike("a\\\\b")]).toEqual([
        ["a%"],
        ["a%", "ab", "a_", "a\\b"],
        ["a_"],
        ["a\\b"],
    ]);
    expect(await refusal(() => namesLike("a\\"))).toEqual([
        "BAD_REQUEST",
        "QUERY_INVALID",
        "like pattern is invalid: cannot end with its escape character",
    ]);
});

test("write a condition without its values", () => {
    // combine text, a number, a list, a missing value and a search
    const condition = {
        AND: [
            { title: { eq: "Salary of Ada" }, level: { gte: 3 } },
            { state: { in: ["open", "done"] } },
            { OR: [{ note: { isNull: true } }, { SEARCH: "salary" }] },
        ],
    };

    expect(Condition.mask(condition)).toBe(
        '{"AND":[{"title":{"eq":"?"},"level":{"gte":"?"}},{"state":{"in":["?","?"]}},{"OR":[{"note":{"isNull":"?"}},{"SEARCH":"?"}]}]}',
    );
});

test("order text by code point", async () => {
    const texts = ["😀", "￿", "é", "z", "b", "B", "a", ""];
    const byByte = texts.toSorted((left, right) =>
        Buffer.compare(UTF8.encode(left), UTF8.encode(right)),
    );
    expect(texts.toSorted((left, right) => Order.codePoints(left, right))).toEqual(byByte);
});

test("refuse descending ranges", async () => {
    // refuse z-a, and read Z-a as Z and a with a hyphen
    const fields = Namespace.fields(sample);
    expect(await refusal(() => Condition.resolve({ name: { characters: "z-a" } }, fields))).toEqual(
        ["BAD_REQUEST", "QUERY_INVALID", "character range 'z-a' is invalid: descending"],
    );
    const set = Predicate.compile(
        Condition.resolve({ name: { characters: "Z-a" } }, fields),
        sample,
    );
    expect([
        Predicate.matches(set, { name: "Za-" }),
        Predicate.matches(set, { name: "_" }),
    ]).toEqual([true, false]);
});

test("refuse mismatched comparisons", async () => {
    // compare text with a number, and a number with a missing field
    expect(await refusal(() => requireCondition({ name: { gt: { field: "count" } } }))).toEqual([
        "BAD_REQUEST",
        "QUERY_INVALID",
        "comparison is invalid: 'condition_sample.name' ('text' ordering) cannot compare with 'count' ('number' ordering)",
    ]);
    expect(await refusal(() => requireCondition({ count: { gt: { field: "missing" } } }))).toEqual([
        "BAD_REQUEST",
        "QUERY_INVALID",
        "column 'missing' is invalid: unknown to 'condition_sample'",
    ]);

    // match lists only in JSON columns
    expect(await refusal(() => requireCondition({ name: { has: "a" } }))).toEqual([
        "BAD_REQUEST",
        "QUERY_INVALID",
        "field 'name' is invalid: matches lists, not text",
    ]);
});

test("read JSON operands", async () => {
    // read the JSON forms the wire sends
    const fields = Namespace.fields(sample);
    expect([
        Condition.resolve({ name: { placeholder: "query" } }, fields),
        Condition.resolve({ name: { ne: { placeholder: "query" } } }, fields),
        Condition.resolve({ count: { field: "ratio" } }, fields),
        Condition.resolve({ count: { gt: { field: "ratio" } } }, fields),
    ]).toEqual([
        Condition.resolve({ name: new Placeholder("query") }, fields),
        Condition.resolve({ name: { ne: new Placeholder("query") } }, fields),
        Predicate.all({
            kind: "compare",
            operator: "eq",
            name: "count",
            value: { field: "ratio" },
        }),
        Predicate.all({
            kind: "compare",
            operator: "gt",
            name: "count",
            value: { field: "ratio" },
        }),
    ]);

    // refuse an unknown operator, a mistyped operand, a negative length, an empty placeholder name and a mistyped negation
    const refused = (condition: Condition) => refusal(() => Condition.resolve(condition, fields));
    expect([
        await refused({ name: { contains: "a" } }),
        await refused({ name: { like: 1 } }),
        await refused({ name: { length: -1 } }),
        await refused({ name: { eq: { placeholder: "" } } }),
        await refused({ name: { NOT: { isNull: false } } }),
    ]).toEqual([
        invalidField("name"),
        invalidField("name"),
        invalidField("name"),
        invalidField("name"),
        invalidField("name"),
    ]);
});

test("refuse conditions beyond a thousand terms", () => {
    // accept a thousand values and refuse one more
    const values = Array.from({ length: 1000 }, (_, index) => index);
    const fields = Namespace.fields(sample);
    Condition.resolve({ count: { in: values } }, fields);
    expect(() => Condition.resolve({ count: { in: values.slice(1) }, name: "a" }, fields)).toThrow(
        "condition is invalid: has 1001 terms, more than 1000",
    );
});

test("match a thousand values", async () => {
    // run in a world of its own
    const world = testSimulation().environment("test");

    const storage = await TestDatabase.create([sample], {
        environment: world,
        isMigrated: true,
    });
    onTestFinished(() => storage.close());
    await storage.database.insert(sample).values([
        { id: 1, count: 999 },
        { id: 2, count: 1000 },
    ]);

    // render a thousand values as a balanced tree
    const values = Array.from({ length: 1000 }, (_, index) => index);
    const rows = await storage.database
        .select()
        .from(sample)
        .where(
            Predicate.render(
                Condition.resolve({ count: { in: values } }, Namespace.fields(sample)),
                Predicate.bind(sample),
            ),
        );
    expect(rows.map((row) => row.id)).toEqual([1]);
});

test("decide relations once read", () => {
    // decide each relation answer
    const predicate = Condition.resolve(
        { OR: [{ NOT: { marks: { name: "a" } } }, { count: 1 }] },
        Namespace.fields(sample),
    );
    const match = Predicate.compile(predicate, sample);
    const decide = (count: number, exists: boolean | undefined) =>
        match({
            field: () => count,
            placeholder: () => null,
            exists: () => exists,
            search: () => undefined,
        });
    expect([decide(1, undefined), decide(0, undefined), decide(0, true), decide(0, false)]).toEqual(
        [true, undefined, false, true],
    );

    // refuse undeclared relations
    expect(() => Predicate.render(predicate, Predicate.bind(sample))).toThrow(
        "relation 'marks' is invalid: undeclared by 'condition_sample'",
    );
});

test("merge ordered rows", () => {
    // order two lists by a shared column
    const marks = defineTable("condition_mark", {
        /** The mark's key. */
        id: text("id").primaryKey(),
        /** An integer. */
        count: integer("count"),
    });
    const merged = Order.merge(
        [{ column: "count", direction: "desc" }],
        [
            {
                name: "samples",
                table: sample,
                rows: [
                    { id: 1, count: 5 },
                    { id: 2, count: 3 },
                ],
            },
            {
                name: "marks",
                table: marks,
                rows: [
                    { id: "a", count: 5 },
                    { id: "b", count: 4 },
                ],
            },
        ],
        3,
    );
    expect(merged).toEqual([
        { name: "marks", row: { id: "a", count: 5 } },
        { name: "samples", row: { id: 1, count: 5 } },
        { name: "marks", row: { id: "b", count: 4 } },
    ]);
});

test("resolve conditions by key", () => {
    const condition: Condition = {
        status: "open",
        due: { isNotNull: true },
        priority: { in: ["high", "low"] },
        assignee: { level: { gt: sql.placeholder("level") } },
        labels: true,
    };
    const predicate = Condition.resolve(condition, new Set(["status", "due", "priority"]));

    // resolve fields to comparisons and any other name to a relation, in key order
    expect(predicate).toEqual({
        kind: "all",
        predicates: [
            {
                kind: "exists",
                via: "assignee",
                where: { level: { gt: sql.placeholder("level") } },
            },
            { kind: "not", predicate: { kind: "missing", name: "due" } },
            { kind: "exists", via: "labels", where: {} },
            { kind: "oneOf", name: "priority", values: ["high", "low"] },
            { kind: "compare", operator: "eq", name: "status", value: "open" },
        ],
    });

    // resolve the same condition with its keys in another order alike, as a manifest's canonical JSON keeps it
    const reordered: Condition = Object.fromEntries(Object.entries(condition).toReversed());
    expect(Condition.resolve(reordered, new Set(["status", "due", "priority"]))).toEqual(predicate);

    // list what the predicate reads
    expect([
        [...Predicate.fields(predicate)],
        Predicate.relations(predicate).map((relation) => relation.via),
        Predicate.size(predicate),
    ]).toEqual([["due", "priority", "status"], ["assignee", "labels"], 8]);

    // round-trip through JSON and the schema to the same predicate, placeholders in their JSON form
    const parsed = Condition.schema.parse(JSON.parse(JSON.stringify(condition)));
    const resolved = Condition.resolve(parsed, new Set(["status", "due", "priority"]));
    expect(JSON.parse(JSON.stringify(resolved))).toEqual(JSON.parse(JSON.stringify(predicate)));
});

/** Filter sample names to those a like pattern matches. */
function namesLike(pattern: string): string[] {
    return ["a%", "ab", "a_", "a\\b"].filter((name) =>
        Predicate.matches(
            Predicate.compile(
                Condition.resolve({ name: { like: pattern } }, Namespace.fields(sample)),
                sample,
            ),
            { name },
        ),
    );
}

/** Require a condition to compare fields of the sample table. */
function requireCondition(condition: Condition) {
    return Predicate.require(Condition.resolve(condition, Namespace.fields(sample)), sample);
}

/** Read the refusal of a field's comparisons that are neither a value nor known comparisons. */
function invalidField(name: string): readonly string[] {
    return [
        "BAD_REQUEST",
        "QUERY_INVALID",
        `condition field '${name}' is invalid: needs a value or comparisons`,
    ];
}

test("imply a broader condition only where every row matching the narrower matches it", () => {
    // draw random pairs, and narrower conditions built from a broader one's conjuncts
    const seed = { value: 11 };
    const rows = Array.from({ length: 60 }, (_, id) =>
        Object.fromEntries<JsonValue>([
            ["id", id],
            ...Object.entries(VALUES).map(([name, values]) => [name, pick(values, seed)] as const),
            ["extra", extraOf(seed)],
            ["tags", pick(LISTS, seed)],
        ]),
    );
    const matching = (where: Condition) => {
        const match = Predicate.compile(Condition.resolve(where, Namespace.fields(sample)), sample);

        return new Set(rows.filter((row) => Predicate.matches(match, row)).map((row) => row["id"]));
    };
    const unsound: unknown[] = [];
    const missed: unknown[] = [];
    for (let index = 0; index < CONDITIONS; index += 1) {
        // check a random pair: implied means every narrower row is a broader row
        const first = draw(seed, 2);
        const second = draw(seed, 2);
        const isImplied = Condition.implies(Condition.json(first), Condition.json(second));
        const broader = matching(second);
        if (isImplied && [...matching(first)].some((id) => !broader.has(id))) {
            unsound.push([first, second]);
        }

        // build a narrower condition from the broader one and another, nested in a conjunction
        const narrower = { AND: [first, { AND: [second] }] };
        if (!Condition.implies(Condition.json(narrower), Condition.json(second))) {
            missed.push([narrower, second]);
        }
    }

    // expect no unsound implication, and every built one found
    expect([unsound, missed]).toEqual([[], []]);
});
