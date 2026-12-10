import { space } from "@destack/account/object";
import { relation, permission } from "@destack/access";
import { defineObject, field } from "@destack/object";
import { argument, plural, t } from "@destack/locale";

/** A person's private mark in their home that they read an object, as Matrix's m.read. */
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
            recent: { kind: "index", on: ["owner", "updatedAt"] },
        },
        access: {
            permissions: {
                read: relation("owner"),
                own: relation("owner"),
                list: permission("own"),
            },
        },
    },
    (method) => ({
        /** Mark the object read now, once per person, and read its notifications. */
        create: method.create("own", { onConflict: { key: "owner" } }),
        list: method.list(),
        /** Move the mark to now. */
        update: method.update("own", { visibility: "package" }),
        delete: method.delete("own"),
    }),
);
