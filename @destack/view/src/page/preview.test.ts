import { principal, through } from "@destack/access";
import { defineObject, field } from "@destack/object";
import { argument, plural, t } from "@destack/locale";
import { schema } from "@destack/schema";
import { expect, test } from "@destack/test";
import { createRoot, flush } from "../solid/reactive.ts";
import { ObjectPreview } from "./preview.ts";

/** A box on a board. */
const box = defineObject({
    name: "box",
    plural: "boxes",
    title: t`${plural(argument("count"), { one: "box", other: "boxes" })}`,
    scope: [principal.space],
    fields: {
        /** Where it is. */
        x: field.number(schema.number()),
        /** How it looks. */
        style: field.struct({
            color: field.string(schema.string()),
            width: field.number(schema.number()),
        }),
    },
    access: { permissions: { read: through("scope", "read") } },
});

test("lay previewed values over rows", () => {
    // preview a place of one box and a color of both
    const rows = [
        { id: "one", x: 1, style: { color: "red", width: 2 } },
        { id: "two", x: 2, style: { color: "red", width: 4 } },
    ];
    const previews = createRoot(() => new ObjectPreview());
    const read = () => {
        flush();

        return previews.over(box, rows);
    };
    const stopPlace = previews.show(box, ["one"], { x: 9 });
    const stopColor = previews.show(box, ["one", "two"], { style: { color: "blue" } });
    const both = read();
    stopPlace();
    const color = read();
    stopColor();

    expect({ both, color, left: read() === rows }).toEqual({
        both: [
            { id: "one", x: 9, style: { color: "blue", width: 2 } },
            { id: "two", x: 2, style: { color: "blue", width: 4 } },
        ],
        color: [
            { id: "one", x: 1, style: { color: "blue", width: 2 } },
            { id: "two", x: 2, style: { color: "blue", width: 4 } },
        ],
        left: true,
    });
});

test("return the same rows where no value differs", () => {
    // preview the stored value of one box, and a box of another query
    const rows = [{ id: "one", x: 1, style: { color: "red", width: 2 } }];
    const previews = createRoot(() => new ObjectPreview());
    previews.show(box, ["one"], { x: 1, style: { color: "red" } });
    previews.show(box, ["two"], { x: 9 });
    flush();

    expect(previews.over(box, rows) === rows).toBe(true);
});
