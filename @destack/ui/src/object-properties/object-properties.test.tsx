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
            name: field.string().labeled(t`name`),
            x: field.number().labeled(t`x`),
            y: field.number().labeled(t`y`),
            width: field.number().labeled(t`width`),
            height: field.number().labeled(t`height`),
            rotation: field.number().labeled(t`rotation`),
            isLocked: field.boolean().labeled(t`locked`),
            depth: field.number().labeled(t`depth`),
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
