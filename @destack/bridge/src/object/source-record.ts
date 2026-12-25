import { none, permission, through } from "@destack/access";
import { space } from "@destack/account/object";
import type { SelectRecord } from "@destack/db";
import { argument, plural, t } from "@destack/locale";
import { defineObject, field, nested } from "@destack/object";
import { DeclarationReference } from "@destack/package/declare";
import { schema } from "@destack/schema";
import { source } from "./source.ts";

/** A change that a provider does not take. */
const WriteRefusal = schema.object({
    /** Why, as the provider says itself, absent where the bridge failed on it. */
    message: schema.string().min(1).exactOptional(),
    /** The values it does not take, absent for a removal. */
    values: schema.jsonObject().exactOptional(),
});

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
            /**
             * The whole record as the provider last had it, unlisted fields included.
             *
             * It is absent while the provider does not have an object that was made here.
             */
            values: field.json(schema.jsonObject()).optional().guard({ read: "inspect" }).hidden(),
            /** The provider's version of it, absent without one. */
            version: field.string().optional().hidden(),
            /** When the object here changed first since, absent with nothing to send. */
            changedAt: field.time().optional().hidden(),
            /** Why the provider does not take the change, absent while it may. */
            refusal: field.json(WriteRefusal).optional().guard({ read: "inspect" }).hidden(),
            /** When the provider no longer had it, absent while it has. */
            goneAt: field.time().optional().hidden(),
        },
        constraints: {
            record: { kind: "index", on: ["source", "key"], unique: true },
            changed: { kind: "index", on: ["source", "changedAt"] },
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
            fields: ["source", "record", "key", "values", "version", "changedAt"],
        }),
        /** Note what the provider has, each value whole, as an update merges the values of JSON. */
        note: method.mutation({
            title: t.context("action")`Note`,
            permission: "control",
            visibility: "package",
            input: schema.object({
                /** The whole record. */
                values: schema.jsonObject().exactOptional(),
                /** The provider's version of it. */
                version: schema.string().nullable().exactOptional(),
                /** When the object here changed first since. */
                changedAt: schema.number().nullable().exactOptional(),
                /** Why the provider does not take the change. */
                refusal: WriteRefusal.nullable().exactOptional(),
                /** When the provider no longer had it. */
                goneAt: schema.number().nullable().exactOptional(),
            }),
        }),
        delete: method.delete({ permission: "control", visibility: "package" }),
    }),
);
/** The provider's record of an object as its table stores it. */
export type SourceRecord = SelectRecord<typeof sourceRecord.table>;
