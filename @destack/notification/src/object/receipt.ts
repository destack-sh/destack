import { space } from "@destack/account/object";
import { relation, permission } from "@destack/access";
import type { SelectRecord } from "@destack/db";
import { defineObject, field } from "@destack/object";
import { argument, plural, t } from "@destack/locale";

/** A person's private mark in their home that they read an object, as Matrix's m.read. */
export const receipt = defineObject(
    {
        name: "receipt",
        plural: "receipts",
        title: t`${plural(argument("count"), { one: "receipt", other: "receipts" })}`,
        scope: space,
        fields: {
            /** The reader. */
            owner: field.subject().caller(),
            /** The object read, of any type and in any space. */
            object: field.reference(),
            /** When the reader last read the object. */
            readAt: field.time().now(),
        },
        constraints: {
            owner: { kind: "unique", on: ["owner", "object"] },
            recent: { kind: "index", on: ["owner", "readAt"] },
        },
        access: {
            permissions: {
                read: relation("owner"),
                write: relation("owner"),
                list: permission("write"),
            },
        },
    },
    (method) => ({
        /** Mark the object read now, once per person. */
        create: method.create({ onConflict: { key: "owner", update: ["readAt"] } }),
        list: method.list(),
        delete: method.delete(),
    }),
);

/** A receipt as its table stores it. */
export type Receipt = SelectRecord<typeof receipt.table>;
