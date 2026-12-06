import { space } from "@destack/account/object";
import { relation, permission } from "@destack/access";
import { defineObject, field } from "@destack/object";
import { argument, plural, t } from "@destack/locale";

/** A principal's private mark that it read an object, as of its last update, as Matrix's m.read. */
export const receipt = defineObject(
    {
        name: "receipt",
        plural: "receipts",
        title: t`${plural(argument("count"), { one: "Receipt", other: "Receipts" })}`,
        scope: space,
        fields: {
            /** The reader. */
            owner: field.subject().caller(),
            /** The object read, of any type and in any space. */
            object: field.reference(),
        },
        constraints: {
            owner: { kind: "unique", on: ["owner", "object"] },
        },
        access: {
            permissions: { own: relation("owner"), list: permission("own") },
        },
    },
    (method) => ({
        /** Mark the object read now, once per principal. */
        create: method.create("own"),
        list: method.list(),
        /** Move the mark to now. */
        update: method.update("own", { visibility: "package" }),
        delete: method.delete("own"),
    }),
);
