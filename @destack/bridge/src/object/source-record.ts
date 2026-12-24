import { none, permission, through } from "@destack/access";
import { space } from "@destack/account/object";
import type { SelectRecord } from "@destack/db";
import { argument, plural, t } from "@destack/locale";
import { defineObject, field, nested } from "@destack/object";
import { DeclarationReference } from "@destack/package/declare";
import { schema } from "@destack/schema";
import { source } from "./source.ts";

/** The provider's record that an object is kept equal to. */
export const sourceRecord = defineObject(
    {
        name: "source-record",
        plural: "sourceRecords",
        title: t`${plural(argument("count"), { one: "source record", other: "source records" })}`,
        icon: "globe",
        scope: space,
        fields: {
            /** The source. */
            source: field
                .reference(source, { delete: "cascade" })
                .local()
                .immutable()
                .labeled(t.context("label")`source`),
            /** The record's shape. */
            record: field.json(DeclarationReference).immutable().hidden(),
            /** The record's key at the provider. */
            key: field
                .string(schema.string().min(1))
                .immutable()
                .guard({ read: "inspect" })
                .hidden(),
            /** The whole record as the provider last had it, unlisted fields included. */
            values: field.json(schema.jsonObject()).guard({ read: "inspect" }).hidden(),
            /** When the provider no longer had it, absent while it has. */
            goneAt: field.time().optional().hidden(),
        },
        constraints: {
            record: { kind: "index", on: ["source", "key"], unique: true },
        },
        access: {
            permissions: {
                list: permission("read"),
                read: through("parent", "read"),
                control: none(),
                /** Read the whole record, which nobody may. */
                inspect: none(),
            },
            reserved: ["inspect"],
        },
        on: [{ trait: "authored" }],
        traits: [nested({ in: "any", add: "control", delete: "cascade" })],
    },
    (method) => ({
        list: method.list(),
        create: method.create({
            permission: "control",
            visibility: "package",
            fields: ["source", "record", "key", "values"],
        }),
        update: method.update({
            permission: "control",
            visibility: "package",
            fields: ["values", "goneAt"],
        }),
        delete: method.delete({ permission: "control", visibility: "package" }),
    }),
);
/** The provider's record of an object as its table stores it. */
export type SourceRecord = SelectRecord<typeof sourceRecord.table>;
