import { expect, test } from "@destack/test";
import { canonicalize, JsonValue } from "./json.ts";
import { fromJsonSchema, SchemaReference, toJsonSchema, toJsonSchemas } from "./schema.ts";
import * as schema from "../validate/index.ts";
import { present } from "../presence/presence.ts";

/** The keys of a person's details. */
const PERSON_KEYS = ["name", "email", "city", "street", "country", "phone", "title"];

/** The seed of the generated schemas, fixed so a failing one repeats. */
const GENERATOR_SEED = 20_261_012;

/** The schemas generated per run: enough to compose every builder at every depth many times. */
const GENERATED_SCHEMAS = 500;

/** The deepest nesting of generated composites. */
const GENERATED_DEPTH = 3;

/** A tree node, recursive through its children. */
type Node = { readonly name: string; readonly children: readonly Node[] };

/** A schema with every declarable builder, so its description has each keyword the import reads. */
function declared() {
    // a recursive tree and an expression union told apart by kind
    const node: schema.Schema<Node> = schema.object({
        name: schema.string().min(1),
        children: schema.array(schema.lazy(() => node)),
    });
    const operand = schema.discriminatedUnion("kind", [
        schema.object({ kind: schema.literal("column"), name: schema.string() }),
        schema.object({ kind: schema.enum(["add", "subtract"]), by: schema.int() }),
        schema.discriminatedUnion("unit", [
            schema.object({ kind: schema.literal("wait"), unit: schema.literal("forever") }),
            schema.object({
                kind: schema.literal("wait"),
                unit: schema.enum(["hour", "day"]),
                count: schema.int(),
            }),
        ]),
    ]);

    return schema.object({
        // strings, each format and its pattern
        title: schema.string().min(1).max(80).meta({ title: "Title" }),
        slug: schema.string().regex(/^[a-z-]+$/u),
        path: schema.string().startsWith("/"),
        file: schema.string().endsWith(".ts"),
        dotted: schema.string().includes("a.b"),
        handle: schema
            .string()
            .regex(/^[a-z]/u)
            .regex(/[a-z]$/u),
        code: schema.string().length(3),
        link: schema.url(),
        mail: schema.email(),
        key: schema.uuidv7(),
        id: schema.guid(),
        payload: schema.base64(),
        day: schema.iso.date(),
        at: schema.iso.datetime(),
        moment: schema.iso.datetime({ offset: true }),
        digest: schema.hash("sha256"),
        mark: schema.emoji(),

        // numbers and their bounds
        count: schema.int().nonnegative(),
        rank: schema.int().positive().max(10),
        ratio: schema.number().gt(0).lt(1).multipleOf(0.25),

        // literals, enums and nullable values
        fixed: schema.literal("on"),
        level: schema.literal([1, 2, 3]),
        status: schema.enum(["open", "closed"]),
        note: schema.string().nullable(),
        mixed: schema.union([schema.string(), schema.number(), schema.null()]),
        anything: schema.json(),
        described: schema.json().meta({ description: "Any value, with a description." }),

        // lists, tuples, records and optional properties
        tags: schema.array(schema.string()).min(1).max(5).readonly(),
        pair: schema.tuple([schema.string(), schema.int()]),
        labels: schema.record(schema.string().regex(/^[a-z]+$/u), schema.string()),
        flags: schema.record(schema.enum(["a", "b"]), schema.boolean()),
        digests: schema.partialRecord(schema.enum(["md5", "sha1"]), schema.string()),
        sources: schema.record(
            schema.union([schema.enum(["home"]), schema.identifier("package")]),
            schema.boolean(),
        ),
        rest: schema.tuple([schema.string()], schema.int()),
        nothing: schema.tuple([]),
        option: schema.string().exactOptional(),
        limit: schema.int().positive().default(10),
        keywords: schema.array(schema.string()).max(3).default([]),

        // recursion and unions of objects
        tree: node,
        operands: schema.array(operand),
        either: schema.union([
            schema.object({ left: schema.string() }),
            schema.object({ right: schema.int() }),
        ]),
    });
}

test("roundtrip every builder", () => {
    // build the schema from its description, and from the canonical form a store keeps, and describe it again
    const described = toJsonSchema(declared());
    const stored = JsonValue.object(JSON.parse(canonicalize(described)));

    expect([toJsonSchema(fromJsonSchema(described)), toJsonSchema(fromJsonSchema(stored))]).toEqual(
        [described, described],
    );
});

test("roundtrip random compositions", () => {
    // generate schemas from a fixed seed, so a failure repeats
    const random = seeded(GENERATOR_SEED);
    const mismatched = Array.from({ length: GENERATED_SCHEMAS }, () => generate(random, 0))
        .map((generated) => toJsonSchema(generated))
        .filter((described) => {
            const again = toJsonSchema(fromJsonSchema(described));

            return JSON.stringify(again) !== JSON.stringify(described);
        });

    expect(mismatched).toEqual([]);
});

test("describe required as a set", () => {
    // declare one object in its authored order, and in the key order canonical JSON stores it in
    const authored = schema.object({ introduced: schema.string(), digest: schema.string() });
    const canonical = schema.object({ digest: schema.string(), introduced: schema.string() });

    // list the required properties in one order for both
    expect([toJsonSchema(authored).required, toJsonSchema(canonical).required]).toEqual([
        ["digest", "introduced"],
        ["digest", "introduced"],
    ]);
});

test("validate like the declaration", () => {
    // parse values the declared schema accepts and refuses with the built schema
    const declaredSchema = schema.object({
        key: schema.uuidv7(),
        ratio: schema.number().gt(0).lt(1).multipleOf(0.25),
        tree: declared().shape.tree,
        operands: declared().shape.operands,
    });
    const built = fromJsonSchema(toJsonSchema(declaredSchema));
    const accepted = {
        key: "01890a5d-ac96-774b-bcce-b302099a8057",
        ratio: 0.5,
        tree: { name: "a", children: [{ name: "b", children: [] }] },
        operands: [
            { kind: "add", by: 2 },
            { kind: "column", name: "x" },
            { kind: "wait", unit: "forever" },
            { kind: "wait", unit: "day", count: 2 },
        ],
    };
    const values = [
        accepted,
        { ...accepted, key: "6f1c2b9e-1d2a-4c3b-9e8f-0a1b2c3d4e5f" },
        { ...accepted, ratio: 0.3 },
        { ...accepted, tree: { name: "a", children: [{ name: "", children: [] }] } },
        { ...accepted, operands: [{ kind: "multiply", by: 2 }] },
        { ...accepted, operands: [{ kind: "wait", unit: "day" }] },
        { ...accepted, other: true },
    ];

    expect(values.map((value) => built.safeParse(value).success)).toEqual(
        values.map((value) => declaredSchema.safeParse(value).success),
    );
});

test("fill declared defaults", () => {
    // build a body whose mentions default to none
    const body = schema.object({
        text: schema.string(),
        mentions: schema.array(schema.string()).default([]),
    });
    const built = fromJsonSchema(toJsonSchema(body));

    // fill the missing mentions, keep the given ones, and describe the default
    expect({
        filled: built.parse({ text: "Done" }),
        given: built.parse({ text: "Done", mentions: ["bob"] }),
        described: toJsonSchema(body),
    }).toEqual({
        filled: { text: "Done", mentions: [] },
        given: { text: "Done", mentions: ["bob"] },
        described: {
            $schema: "https://json-schema.org/draft/2020-12/schema",
            type: "object",
            properties: {
                text: { type: "string" },
                mentions: { default: [], type: "array", items: { type: "string" } },
            },
            required: ["text"],
            additionalProperties: false,
        },
    });
});

test("copy imported defaults", () => {
    // build a body whose tags default to one tag
    const built = fromJsonSchema({
        type: "object",
        properties: { tags: { type: "array", items: { type: "string" }, default: ["new"] } },
        additionalProperties: false,
    });

    // change one filled default, and fill the next absent property untouched
    const first = schema.object({ tags: schema.array(schema.string()) }).parse(built.parse({}));
    first.tags.push("changed");

    expect([first, built.parse({})]).toEqual([{ tags: ["new", "changed"] }, { tags: ["new"] }]);
});

test("refuse invalid imported defaults", () => {
    expect(() =>
        fromJsonSchema({
            type: "object",
            properties: { limit: { type: "integer", minimum: 1, default: 0 } },
            additionalProperties: false,
        }),
    ).toThrow(new TypeError("json schema default 0 does not match its schema"));
});

test("read the description's name", () => {
    const named = schema.array(schema.string()).meta({ id: "tags" });

    expect(
        [named, named.min(1), named.nullable(), named.or(schema.number()), schema.string()].map(
            (each) => SchemaReference.root(JsonValue.object(toJsonSchema(each))),
        ),
    ).toEqual(["tags", "tags", "tags", null, null]);
});

test("resolve a description to its root's definition or registered schema", () => {
    // resolve a named schema inline, the same schema by its registered id, and a plain one
    const named = schema.record(schema.string(), schema.number()).meta({ id: "counts" });
    const registry = { counts: named };
    const counts = {
        type: "object",
        propertyNames: { type: "string" },
        additionalProperties: { type: "number" },
    };

    expect(
        [toJsonSchema(named), toJsonSchema(named, registry), toJsonSchema(schema.string())].map(
            (each) => SchemaReference.resolve(JsonValue.object(each), registry),
        ),
    ).toEqual([
        counts,
        counts,
        { $schema: "https://json-schema.org/draft/2020-12/schema", type: "string" },
    ]);
});

test("validate narrowed named schemas", () => {
    // a named list, narrowed to two to three items beside its name
    const named = schema.array(schema.string()).meta({ id: "tags" });
    const narrowed = fromJsonSchema(toJsonSchema(named.min(2).max(3)));

    expect(
        [["a"], ["a", "b"], ["a", "b", "c", "d"], ["a", 1]].map(
            (value) => narrowed.safeParse(value).success,
        ),
    ).toEqual([false, true, false, false]);
});

test("refer to registered schemas by id", () => {
    // describe a named list inside an object, the list registered
    const tags = schema.array(schema.string()).meta({ id: "tags" });
    const registry = { tags };
    const described = toJsonSchema(schema.object({ tags, first: tags.exactOptional() }), registry);
    const read = fromJsonSchema(described, registry);

    expect({
        described,
        root: SchemaReference.root(JsonValue.object(toJsonSchema(tags, registry))),
        valid: [{ tags: ["a"] }, { tags: [1] }].map((value) => read.safeParse(value).success),
    }).toEqual({
        described: {
            $schema: "https://json-schema.org/draft/2020-12/schema",
            type: "object",
            properties: { tags: { $ref: "destack:tags" }, first: { $ref: "destack:tags" } },
            required: ["tags"],
            additionalProperties: false,
        },
        root: "tags",
        valid: [true, false],
    });

    // refuse an id the reader lacks
    expect(() => fromJsonSchema(described)).toThrow(
        new TypeError("registered schema 'tags' not found"),
    );
});

test("read the label of a member back", () => {
    // describe a member people read by its label
    const described = toJsonSchema(
        schema.object({ city: schema.string().meta({ label: "city" }) }),
    );

    // build the same description from it
    expect(toJsonSchema(fromJsonSchema(described))).toEqual(described);
    expect(described["properties"]).toEqual({ city: { type: "string", label: "city" } });
});

test("refuse unresolved references", () => {
    expect(() => fromJsonSchema({ $ref: "#/$defs/missing" })).toThrow(
        new TypeError("schema reference '#/$defs/missing' does not resolve"),
    );
});

test("refuse undeclarable keywords", () => {
    expect(() => fromJsonSchema({ type: "string", not: { type: "number" } })).toThrow(
        new TypeError("json schema not of a schema other than any value is not declarable"),
    );
    expect(() =>
        fromJsonSchema({ type: "array", items: { type: "string" }, uniqueItems: true }),
    ).toThrow(new TypeError("json schema keywords 'uniqueItems' are not declarable"));
    expect(() =>
        fromJsonSchema({ type: "object", properties: { title: { type: "string" } } }),
    ).toThrow(
        new TypeError(
            'json schema object {"type":"object","properties":{"title":{"type":"string"}}} is not declarable',
        ),
    );
    expect(() => fromJsonSchema({ type: "string", default: "lunch" })).toThrow(
        new TypeError("json schema keywords 'default' are not declarable"),
    );
    expect(() => fromJsonSchema({ enum: ["low", "high"] })).toThrow(
        new TypeError('json schema {"enum":["low","high"]} has no type'),
    );
    expect(() => fromJsonSchema({ type: "string", format: "uuid", pattern: "^[0-9]+$" })).toThrow(
        new TypeError("json schema format 'uuid' with patterns '^[0-9]+$' is not declarable"),
    );
});

test("refuse lookaround patterns", () => {
    // match a pattern that backtracks exponentially in JavaScript's own engine, which would hang here
    const built = fromJsonSchema({ type: "string", pattern: "^(a+)+$" });
    expect([
        built.safeParse("a".repeat(40)).success,
        built.safeParse(`${"a".repeat(40)}b`).success,
    ]).toEqual([true, false]);

    // refuse a lookaround, which no linear engine matches, when reading and when describing it
    const refusal = new TypeError("json schema pattern '^(?!xn$)' is not declarable");
    expect(() => fromJsonSchema({ type: "string", pattern: "^(?!xn$)" })).toThrow(refusal);
    expect(() => toJsonSchema(schema.string().regex(/^(?!xn$)/u))).toThrow(refusal);
});

/** Draw numbers in [0, 1) from a seed, as a 32-bit linear congruential generator does. */
function seeded(seed: number): () => number {
    let state = seed >>> 0;

    return () => {
        state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;

        return state / 2 ** 32;
    };
}

/** Pick one of some choices with a random draw. */
function pick<Value>(random: () => number, choices: readonly Value[]): Value {
    const chosen = choices[Math.floor(random() * choices.length)];
    if (chosen === undefined) {
        throw new RangeError("choice list is empty");
    }

    return chosen;
}

/** Generate a declarable schema, composites above leaves until the depth runs out. */
function generate(random: () => number, depth: number): schema.Schema {
    // build a leaf at the deepest level, or by chance above it
    const isLeaf = depth >= GENERATED_DEPTH || random() < 0.35;
    if (isLeaf) {
        return pick(random, [
            () => schema.string(),
            () => schema.string().min(1).max(40),
            () => schema.string().regex(/^[a-z]+$/u),
            () => schema.email(),
            () => schema.url(),
            () => schema.int().min(0).max(100),
            () => schema.number(),
            () => schema.boolean(),
            () => schema.literal("fixed"),
            () => schema.enum(["first", "second", "third"]),
            () => schema.null(),
        ])();
    }

    // compose the next level's schemas
    const inner = () => generate(random, depth + 1);
    const composite = pick(random, [
        () =>
            schema.object(
                Object.fromEntries(
                    ["alpha", "beta", "gamma"]
                        .slice(0, 1 + Math.floor(random() * 3))
                        .map((key) => [key, random() < 0.3 ? inner().exactOptional() : inner()]),
                ),
            ),
        () => schema.array(inner()),
        () => schema.tuple([inner(), inner()]),
        () => schema.tuple([inner()], inner()),
        () => schema.record(schema.string(), inner()),
        () => schema.record(schema.enum(["north", "south"]), inner()),
        () => schema.partialRecord(schema.enum(["east", "west"]), inner()),
        () => schema.union([inner(), inner()]),
        () =>
            schema.discriminatedUnion("kind", [
                schema.object({ kind: schema.literal("one"), value: inner() }),
                schema.object({ kind: schema.literal("two"), other: inner() }),
            ]),
        () => inner().nullable(),
    ]);

    return composite();
}

test("describe once frozen", () => {
    // describe one schema twice
    const note = schema.object({ title: schema.string().min(1) });
    const first = toJsonSchema(note);
    const second = toJsonSchema(note);

    // answer one description, frozen at every depth, so no caller changes another's
    expect([second === first, Object.isFrozen(first), Object.isFrozen(first.properties)]).toEqual([
        true,
        true,
        true,
    ]);
    expect(() => Object.assign(first, { title: "changed" })).toThrow(TypeError);
});

/** Build a person's details, large enough to share. */
function person() {
    return schema.object(
        Object.fromEntries(PERSON_KEYS.map((key) => [key, schema.string().min(1).max(200)])),
    );
}

test("share a named schema between documents", () => {
    // read two documents with the same named schema, and describe both as one
    const time = schema.string().max(5).meta({ id: "time" });
    const day = schema.object({ from: time, to: time });
    const named = new Map<string, schema.Schema<JsonValue>>();
    const read = (each: schema.Schema) => fromJsonSchema(toJsonSchema(each), {}, named);
    const both = schema.object({ days: read(schema.array(day)), times: read(schema.array(time)) });

    expect(toJsonSchema(both)).toEqual(
        toJsonSchema(schema.object({ days: schema.array(day), times: schema.array(time) })),
    );

    // refuse another schema of the name
    const other = schema.string().max(8).meta({ id: "time" });
    expect(() => read(schema.array(other))).toThrow(
        new TypeError("schema 'time' is invalid: defined twice, each time different"),
    );
});

test("read schemas that refer to themselves without a name", () => {
    // read a tree and a list from their own documents, and describe both as one
    const tree = schema.object({
        get children() {
            return schema.array(tree);
        },
    });
    const list = schema.object({
        value: schema.string(),
        get next() {
            return list.exactOptional();
        },
    });
    const named = new Map<string, schema.Schema<JsonValue>>();
    const read = (each: schema.Schema) => fromJsonSchema(toJsonSchema(each), {}, named);

    expect(
        toJsonSchema(schema.object({ tree: read(tree.array()), list: read(list.array()) })),
    ).toEqual(toJsonSchema(schema.object({ tree: tree.array(), list: list.array() })));
});

test("share repeated parts by content", () => {
    // build a large part twice, and a small one
    const small = schema.object({ id: schema.string() });
    const described = toJsonSchemas({
        first: schema.object({ owner: person(), id: small }),
        second: schema.object({ editor: person() }),
        third: small,
    });
    const { $schema: _schema, ...part } = toJsonSchema(person());

    // share the large part, and keep the small one inline
    expect(described).toEqual({
        $defs: { "0": part },
        schemas: {
            first: {
                type: "object",
                properties: {
                    owner: { $ref: "#/$defs/0" },
                    id: {
                        type: "object",
                        properties: { id: { type: "string" } },
                        required: ["id"],
                        additionalProperties: false,
                    },
                },
                required: ["id", "owner"],
                additionalProperties: false,
            },
            second: {
                type: "object",
                properties: { editor: { $ref: "#/$defs/0" } },
                required: ["editor"],
                additionalProperties: false,
            },
            third: {
                type: "object",
                properties: { id: { type: "string" } },
                required: ["id"],
                additionalProperties: false,
            },
        },
    });

    // validate a schema with its shared parts
    const shared = present(described.schemas["second"], "the second schema");
    const second = fromJsonSchema({ ...shared, $defs: described.$defs });
    const editor = Object.fromEntries(PERSON_KEYS.map((key) => [key, "x"]));
    expect([
        second.safeParse({ editor }).success,
        second.safeParse({ editor: {} }).success,
    ]).toEqual([true, false]);
});
