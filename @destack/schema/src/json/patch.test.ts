import { expect, test } from "@destack/test";
import { z } from "zod";
import { JsonValue } from "./json.ts";
import { MergePatch } from "./patch.ts";
import { toJsonSchema } from "./schema.ts";

/** A branch of a tree. */
interface Branch {
    /** The branches below it. */
    readonly children: readonly Branch[];
}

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
    expect(EXAMPLES.map(([target, patch]) => MergePatch.apply(target, patch))).toEqual(
        EXAMPLES.map(([, , result]) => result),
    );
});

test("take patches of an object schema, null removing a member", () => {
    // patch a record of numbers and an object with a required member
    const record = MergePatch.schema(z.record(z.string(), z.number()));
    const object = MergePatch.schema(z.strictObject({ title: z.string(), size: z.number() }));

    // take partial patches and removals, refuse wrong values, and patch no scalar schema
    expect({
        record: [{ alpha: 1, beta: null }, { alpha: "x" }].map(
            (patch) => record?.safeParse(patch).success,
        ),
        object: [{ size: 2 }, { title: null }, { other: 1 }, { size: "x" }].map(
            (patch) => object?.safeParse(patch).success,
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

test("take patches of a union of objects, one turning into another", () => {
    // patch a tree whose node is a leaf or a split of nodes
    type Node = { kind: "leaf"; id: string } | { kind: "split"; children: Node[] };
    const leaf = z.strictObject({ kind: z.literal("leaf"), id: z.string() });
    const node: z.ZodType<Node> = z.lazy(() =>
        z.union([leaf, z.strictObject({ kind: z.literal("split"), children: z.array(node) })]),
    );
    const tree = MergePatch.schema(z.strictObject({ root: node.exactOptional() }));

    // take a leaf turned into a split and a renamed leaf, refuse a member of neither
    const split = { kind: "split", children: [{ kind: "leaf", id: "a" }], id: null };
    expect(
        [{ root: split }, { root: { id: "b" } }, { root: { other: 1 } }].map(
            (patch) => tree?.safeParse(patch).success,
        ),
    ).toEqual([true, true, false]);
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

test("diff a value into the patch that rebuilds it", () => {
    // turn a leaf into a split: drop its keys, take the shared kind's change, and leave the rest
    const before: JsonValue = { root: { kind: "leaf", id: "a", items: [1] }, active: "a" };
    const after: JsonValue = { root: { kind: "split", children: [], sizes: [] }, active: "a" };
    const patch = MergePatch.diff(before, after);

    // check each RFC example's diff rebuilds its result, the leaf into split one included
    const rebuilt = EXAMPLES.filter(([, , result]) => !hasNull(result)).map(
        ([original, , result]) => MergePatch.apply(original, MergePatch.diff(original, result)),
    );

    expect({ patch, applied: MergePatch.apply(before, patch), rebuilt }).toEqual({
        patch: { root: { kind: "split", id: null, items: null, children: [], sizes: [] } },
        applied: after,
        rebuilt: EXAMPLES.filter(([, , result]) => !hasNull(result)).map(([, , result]) => result),
    });
});

test("refuse to diff a null into an object", () => {
    expect(() => MergePatch.diff({ alpha: "b" }, { alpha: null })).toThrow(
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
