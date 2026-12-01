import { expect, test } from "@destack/test";
import * as schema from "./index.ts";

test("decide optional keys", () => {
    expect(
        [
            schema.string(),
            schema.string().exactOptional(),
            schema.string().default("none"),
            schema.string().nullable(),
        ].map((type) => schema.isOptional(type)),
    ).toEqual([false, true, true, false]);
});

test("unwrap wrappers", () => {
    const text = schema.string();

    expect(
        [
            text,
            text.exactOptional(),
            text.nullable(),
            text.default("none"),
            text.nullable().exactOptional(),
        ].map((type) => schema.unwrap(type) === text),
    ).toEqual([true, true, true, true, true]);
});
