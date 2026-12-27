import * as z from "zod";
import { expect, refusal, test } from "@destack/test";
import { JsonValue, MergePatch, schema, skipUnknown } from "../index.ts";

/** A shape with objects at every depth. */
const Shape = schema.object({
    id: schema.string(),
    owner: schema.object({ name: schema.string() }).exactOptional(),
    parts: schema.array(schema.object({ size: schema.number() })),
    byName: schema.record(schema.string(), schema.object({ size: schema.number() })),
    source: schema.discriminatedUnion("kind", [
        schema.object({ kind: schema.literal("file"), path: schema.string() }),
        schema.object({ kind: schema.literal("none") }),
    ]),
    icon: schema.union([
        schema.object({ emoji: schema.string() }),
        schema.object({ icon: schema.string(), color: schema.string().exactOptional() }),
    ]),
});

/** A value of this release. */
const VALUE = {
    id: "a",
    owner: { name: "Ada" },
    parts: [{ size: 1 }, { size: 2 }],
    byName: { first: { size: 1 } },
    source: { kind: "file", path: "a.txt" },
    icon: { icon: "bell", color: "red" },
};

test("skip the fields of a later release at every depth", () => {
    // add a field to each object
    const later = { added: 1 };
    const given = {
        ...VALUE,
        ...later,
        owner: { ...VALUE.owner, ...later },
        parts: VALUE.parts.map((each) => ({ ...each, ...later })),
        byName: { first: { size: 1, ...later } },
        source: { ...VALUE.source, ...later },
        icon: { ...VALUE.icon, ...later },
    };
    const before = structuredClone(given);
    expect([skipUnknown(Shape, given), skipUnknown(Shape, VALUE), given]).toEqual([
        VALUE,
        VALUE,
        before,
    ]);
});

test("refuse a value that is invalid without unknown fields", async () => {
    // miss a field, take another type and another variant, beside an unknown field
    const invalid = [
        { ...VALUE, id: 1, added: 1 },
        { ...VALUE, parts: [{ added: 1 }], added: 1 },
        { ...VALUE, source: { kind: "later", added: 1 } },
        { ...VALUE, icon: { added: 1 } },
        "a",
    ];
    const paths = await Promise.all(
        invalid.map(async (each) => {
            try {
                return skipUnknown(Shape, each);
            } catch (error) {
                return error instanceof schema.Error
                    ? error.issues.map(({ path }) => path)
                    : await refusal(Promise.reject(error));
            }
        }),
    );
    expect(paths).toEqual([
        [["id"]],
        [["parts", 0, "size"]],
        [["source", "kind"]],
        [["icon"]],
        [[]],
    ]);
});

test("check a refinement without unknown fields", () => {
    // refuse a range that ends before it starts
    const Range = schema
        .object({ from: schema.number(), to: schema.number() })
        .refine(({ from, to }) => from <= to, { message: "must end after its start" });
    expect(skipUnknown(Range, { from: 1, to: 2, added: 1 })).toEqual({ from: 1, to: 2 });
    expect(() => skipUnknown(Range, { from: 2, to: 1, added: 1 })).toThrow("must end after");
});

test("end on an unknown field that the schema itself adds", () => {
    // turn a text into an object with a field that the next schema refuses
    const Added = z.preprocess(
        (value) => ({ name: value, added: 1 }),
        schema.object({ name: schema.string() }),
    );
    expect(() => skipUnknown(Added, "Ada")).toThrow(schema.Error);
    expect(() => skipUnknown(schema.object({ owner: Added }), { owner: "Ada", later: 1 })).toThrow(
        schema.Error,
    );
});

/** Write a value that an earlier release read and changed. */
function rewritten(validator: schema.Schema<JsonValue>, stored: JsonValue, changed: JsonValue) {
    const read = skipUnknown(validator, stored);

    return MergePatch.apply(validator, stored, MergePatch.diff(validator, read, changed));
}

test("keep skipped fields in merged objects and lose them in arrays", () => {
    // change a color, then the only place
    const Style = schema.object({ style: schema.object({ color: schema.string() }) });
    const Place = schema.object({ name: schema.string() });
    const Places = schema.object({ places: schema.array(Place) });
    const stored = { places: [{ name: "Bern", added: 1 }] };
    expect([
        rewritten(Style, { style: { color: "red", added: 1 } }, { style: { color: "blue" } }),
        rewritten(Places, stored, { places: [{ name: "Basel" }] }),
    ]).toEqual([{ style: { color: "blue", added: 1 } }, { places: [{ name: "Basel" }] }]);
});
