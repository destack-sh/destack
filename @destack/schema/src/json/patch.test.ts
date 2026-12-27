import { expect, test } from "@destack/test";
import { z } from "zod";
import { JsonValue } from "./json.ts";
import { MergePatch } from "./patch.ts";
import { toJsonSchema } from "./schema.ts";

/** The seed the drawn schemas come from. */
const GENERATOR_SEED = 20_261_227;

/** A branch of a tree. */
interface Branch {
    /** The branches below it. */
    readonly children: readonly Branch[];
}

/** Any JSON that merges at each level the examples have, a scalar or an array in its place too. */
const NESTED = z.record(z.string(), z.record(z.string(), z.record(z.string(), z.json())));

/** RFC 7396's Appendix A examples, keys written out: the original, the patch and the result. */
const EXAMPLES: readonly (readonly [JsonValue, JsonValue, JsonValue])[] = [
    [{ alpha: "b" }, { alpha: "c" }, { alpha: "c" }],
    [{ alpha: "b" }, { beta: "c" }, { alpha: "b", beta: "c" }],
    [{ alpha: "b" }, { alpha: null }, {}],
    [{ alpha: "b", beta: "c" }, { alpha: null }, { beta: "c" }],
    [{ alpha: ["b"] }, { alpha: "c" }, { alpha: "c" }],
    [{ alpha: "c" }, { alpha: ["b"] }, { alpha: ["b"] }],
    [{ alpha: { beta: "c" } }, { alpha: { beta: "d", gamma: null } }, { alpha: { beta: "d" } }],
    [{ alpha: [{ beta: "c" }] }, { alpha: [1] }, { alpha: [1] }],
    [
        ["a", "b"],
        ["c", "d"],
        ["c", "d"],
    ],
    [{ alpha: "b" }, ["c"], ["c"]],
    [{ alpha: "foo" }, null, null],
    [{ alpha: "foo" }, "bar", "bar"],
    [{ epsilon: null }, { alpha: 1 }, { epsilon: null, alpha: 1 }],
    [[1, 2], { alpha: "b", gamma: null }, { alpha: "b" }],
    [{}, { alpha: { bravo: { charlie: null } } }, { alpha: { bravo: {} } }],
];

test("apply the RFC's merge patches", () => {
    expect(EXAMPLES.map(([target, patch]) => MergePatch.apply(NESTED, target, patch))).toEqual(
        EXAMPLES.map(([, , result]) => result),
    );
});

test("take patches of an object schema, null removing a member", () => {
    // patch a record of numbers and an object with a required member
    const record = MergePatch.schema(z.record(z.string(), z.number()));
    const box = MergePatch.schema(z.strictObject({ title: z.string(), size: z.number() }));

    // take partial patches and removals, refuse wrong values, and patch no scalar schema
    expect({
        record: [{ alpha: 1, beta: null }, { alpha: "x" }].map(
            (patch) => record?.safeParse(patch).success,
        ),
        object: [{ size: 2 }, { title: null }, { other: 1 }, { size: "x" }].map(
            (patch) => box?.safeParse(patch).success,
        ),
        scalar: MergePatch.schema(z.string()),
    }).toEqual({
        record: [true, false],
        object: [true, true, false, false],
        scalar: undefined,
    });
});

test("take patches of an object's other members, null removing one", () => {
    // patch an object whose other members are numbers
    const patch = MergePatch.schema(z.strictObject({ title: z.string() }).catchall(z.number()));

    expect(
        [{ size: 2, old: null }, { size: "x" }].map((each) => patch?.safeParse(each).success),
    ).toEqual([true, false]);
});

test("describe two fields patching one recursive schema together", () => {
    // patch a tree of recursive branches in two fields of one object
    const branch: z.ZodType<Branch> = z.strictObject({ children: z.array(z.lazy(() => branch)) });
    const tree = z.strictObject({ root: branch });
    const patches = z.strictObject({
        first: MergePatch.schema(tree) ?? z.never(),
        second: MergePatch.schema(tree) ?? z.never(),
    });

    // describe both alike, and take a patch of each
    const { properties } = toJsonSchema(patches);
    const patch = { first: { root: { children: [{ children: [] }] } }, second: { root: null } };
    expect({ second: properties?.["second"], parsed: patches.parse(patch) }).toEqual({
        second: properties?.["first"],
        parsed: patch,
    });
});

test("replace a union's value whole", () => {
    // patch an icon that is an emoji or a file, and a tree whose node is a leaf or a split of nodes
    const icon = z.strictObject({
        icon: z.union([
            z.strictObject({ emoji: z.string() }),
            z.strictObject({ file: z.string() }),
        ]),
    });
    type Node = { kind: "leaf"; id: string } | { kind: "split"; children: Node[] };
    const leaf = z.strictObject({ kind: z.literal("leaf"), id: z.string() });
    const node: z.ZodType<Node> = z.lazy(() =>
        z.union([leaf, z.strictObject({ kind: z.literal("split"), children: z.array(node) })]),
    );
    const tree = z.strictObject({ root: node.exactOptional() });

    // turn a leaf into a split, and refuse a part of a leaf
    const split: { root: Node } = {
        root: { kind: "split", children: [{ kind: "leaf", id: "a" }] },
    };
    expect({
        icon: MergePatch.apply(icon, { icon: { emoji: "🗺️" } }, { icon: { file: "map.png" } }),
        tree: MergePatch.apply(tree, { root: { kind: "leaf", id: "a" } }, split),
        diff: MergePatch.diff(tree, { root: { kind: "leaf", id: "a" } }, split),
        taken: [split, { root: null }, { root: { id: "b" } }].map(
            (patch) => MergePatch.schema(tree)?.safeParse(patch).success,
        ),
    }).toEqual({
        icon: { icon: { file: "map.png" } },
        tree: split,
        diff: split,
        taken: [true, true, false],
    });
});

test("replace a discriminated union's value whole", () => {
    // patch a state that is waiting for a code or failed
    const state = z.discriminatedUnion("kind", [
        z.strictObject({ kind: z.literal("waiting"), email: z.string() }),
        z.strictObject({ kind: z.literal("failed"), reason: z.string() }),
    ]);
    const patch = MergePatch.schema(z.strictObject({ state }));

    // take a whole other state, and refuse a part of one
    expect(
        [{ state: { kind: "failed", reason: "gone" } }, { state: { email: "a@b.test" } }].map(
            (each) => patch?.safeParse(each).success,
        ),
    ).toEqual([true, false]);
});

test("replace an atomic object whole", () => {
    // patch a cover whose file is atomic
    const file = z.strictObject({ name: z.string(), size: z.number() }).meta({ atomic: true });
    const patch = MergePatch.schema(
        z.strictObject({ cover: z.strictObject({ file, focus: z.number() }) }),
    );

    // take a whole file beside a focus, and refuse a part of one
    expect(
        [
            { cover: { file: { name: "a.png", size: 1 } } },
            { cover: { focus: 0.5 } },
            { cover: { file: { name: "a.png" } } },
        ].map((each) => patch?.safeParse(each).success),
    ).toEqual([true, true, false]);
});

test("diff an example's value into the patch that rebuilds it", () => {
    const examples = EXAMPLES.filter(([, , result]) => !hasNull(result));

    expect(
        examples.map(([original, , result]) =>
            MergePatch.apply(
                NESTED,
                original,
                MergePatch.diff<JsonValue>(NESTED, original, result),
            ),
        ),
    ).toEqual(examples.map(([, , result]) => result));
});

test("rebuild any value of any schema from its diff", () => {
    // draw schemas, and two values of each
    const random = seeded(GENERATOR_SEED);
    const wrong = Array.from({ length: 2000 }, () => {
        const { schema, value } = drawn(random, 4);
        const [before, after] = [value(), value()];
        const patch = MergePatch.diff(schema, before, after);

        // require a patch its schema takes, which rebuilds the value
        const applied = MergePatch.apply(schema, before, patch);
        const isRight =
            JsonValue.equals(applied, after) &&
            schema.safeParse(applied).success &&
            (MergePatch.schema(schema) ?? schema).safeParse(patch).success;

        return isRight ? [] : [{ before, after, patch, applied }];
    }).flat();

    expect(wrong).toEqual([]);
});

test("miss only required members after any patch of any value", () => {
    // draw a value and the patch between two others of its schema
    const random = seeded(GENERATOR_SEED + 1);
    const wrong = Array.from({ length: 2000 }, () => {
        const { schema, value } = drawn(random, 4);
        const [target, patch] = [value(), MergePatch.diff(schema, value(), value())];

        // find the issues of a member that is there
        const applied = MergePatch.apply(schema, target, patch);
        const issues = schema.safeParse(applied).error?.issues ?? [];
        const isRight = issues.every(({ path }) => at(applied, path) === undefined);

        return isRight ? [] : [{ target, patch, applied }];
    }).flat();

    expect(wrong).toEqual([]);
});

test("refuse to diff a null into an object", () => {
    expect(() => MergePatch.diff<JsonValue>(NESTED, { alpha: "b" }, { alpha: null })).toThrow(
        new TypeError("a merge patch cannot set 'alpha' to null"),
    );
});

/** Report whether a value has a null inside an object, which no patch writes. */
function hasNull(value: JsonValue): boolean {
    const values = JsonValue.isObject(value)
        ? JsonValue.values(value)
        : JsonValue.isArray(value)
          ? value
          : [];

    return values.some((each) => each === null || hasNull(each));
}

/** Read the value at a path, absent where the path ends early. */
function at(value: JsonValue, path: readonly PropertyKey[]): JsonValue | undefined {
    return path.reduce<JsonValue | undefined>((found, key) => {
        if (found === undefined || (!JsonValue.isArray(found) && !JsonValue.isObject(found))) {
            return undefined;
        } else {
            return JsonValue.isArray(found) ? found[Number(key)] : found[String(key)];
        }
    }, value);
}

/** A drawn schema, and how to draw its values. */
interface Drawn {
    /** The schema. */
    readonly schema: z.ZodType<JsonValue>;
    /** Draw a value of the schema. */
    readonly value: () => JsonValue;
}

/** Draw a schema of up to some levels. */
function drawn(random: () => number, levels: number): Drawn {
    // draw a number, alone at the last level
    const kind = levels === 0 ? 0 : Math.floor(random() * 7);
    if (kind === 0) {
        return { schema: z.number(), value: () => Math.floor(random() * 3) };
    }
    // draw an array
    else if (kind === 1) {
        const each = drawn(random, levels - 1);

        return {
            schema: z.array(each.schema),
            value: () => Array.from({ length: Math.floor(random() * 3) }, () => each.value()),
        };
    }
    // draw a record of a few keys
    else if (kind === 2) {
        const each = drawn(random, levels - 1);

        return {
            schema: z.record(z.string(), each.schema),
            value: () =>
                Object.fromEntries(
                    ["a", "b", "c"]
                        .filter(() => random() < 0.5)
                        .map((key): [string, JsonValue] => [key, each.value()]),
                ),
        };
    }
    // draw a plain union of two objects
    else if (kind === 3) {
        const options = [objectOf(random, levels, "left"), objectOf(random, levels, "right")];

        return {
            schema: z.union(options.map((option) => option.schema)),
            value: () =>
                (options[Math.floor(random() * options.length)] ?? options[0])?.value() ?? 0,
        };
    }
    // draw an object behind a lazy schema
    else if (kind === 4) {
        const { schema, value } = objectOf(random, levels, "lazy");

        return { schema: z.lazy(() => schema), value };
    }
    // draw an object that patches replace whole
    else if (kind === 5) {
        const { schema, value } = objectOf(random, levels, "atomic");

        return { schema: schema.meta({ atomic: true }), value };
    }
    // draw an object
    else {
        return objectOf(random, levels, "object");
    }
}

/** Draw an object of a kind, one member required and one optional. */
function objectOf(random: () => number, levels: number, kind: string): Drawn {
    const [first, second] = [drawn(random, levels - 1), drawn(random, levels - 1)];

    return {
        schema: z.strictObject({
            kind: z.literal(kind),
            first: first.schema,
            second: second.schema.exactOptional(),
        }),
        value: () => ({
            kind,
            first: first.value(),
            ...(random() < 0.5 ? { second: second.value() } : {}),
        }),
    };
}

/** Draw numbers in [0, 1) from a seed, as a 32-bit linear congruential generator does. */
function seeded(seed: number): () => number {
    let state = seed >>> 0;

    return () => {
        state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;

        return state / 2 ** 32;
    };
}
