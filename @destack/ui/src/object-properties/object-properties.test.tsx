import { none } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { defineObject, field } from "@destack/object";
import { Scope } from "@destack/sync";
import { expect, test } from "@destack/test";
import { ObjectProperty } from "./index.ts";

/** A shape set by its position, size, turn, lock and name. */
const shape = defineObject(
    {
        name: "shape",
        plural: "shapes",
        title: t`${plural(argument("count"), { one: "shape", other: "shapes" })}`,
        scope: Scope.universe.id,
        fields: {
            name: field.string(),
            x: field.number(),
            y: field.number(),
            width: field.number(),
            height: field.number(),
            rotation: field.number(),
            isLocked: field.boolean(),
            depth: field.number(),
        },
        access: { permissions: { read: none(), write: none() } },
    },
    (method) => ({ update: method.update({ permission: "write" }) }),
);

test("pair neighbouring numbers into lines", () => {
    const lines = ObjectProperty.lines(shape, [
        "name",
        "x",
        "y",
        "width",
        "height",
        "rotation",
        "isLocked",
        "depth",
    ]);

    // pair numbers two by two, a number without a neighbour alone, and every other field alone
    expect(lines).toEqual([
        ["name"],
        ["x", "y"],
        ["width", "height"],
        ["rotation"],
        ["isLocked"],
        ["depth"],
    ]);
});
