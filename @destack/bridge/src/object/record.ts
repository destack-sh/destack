import { none, permission, through } from "@destack/access";
import { space } from "@destack/account/object";
import { Expression, type SelectRecord } from "@destack/db";
import { argument, plural, t } from "@destack/locale";
import { defineObject, field, nested } from "@destack/object";
import { DeclarationReference } from "@destack/package/declare";
import { schema } from "@destack/schema";
import { RefusalReason } from "../declare/collection.ts";
import { source } from "./source.ts";

/** The progress of a creation in several steps. */
export const RecordProgress = schema.object({
    /** What the collection continues with. */
    state: schema.jsonObject(),
    /** The values of the object at the first step. */
    values: schema.jsonObject(),
    /** How often the provider did not confirm the record. */
    failures: schema.number().int().nonnegative(),
});
/** The progress of a creation in several steps. */
export type RecordProgress = schema.Infer<typeof RecordProgress>;

/** A provider's record and its link to an object. */
export const record = defineObject(
    {
        name: "record",
        plural: "records",
        title: t`${plural(argument("count"), { one: "record", other: "records" })}`,
        icon: "globe",
        restore: "owned",
        scope: space,
        fields: {
            /** The source. */
            source: field
                .reference(source, { delete: "cascade" })
                .local()
                .immutable()
                .labeled(t.context("label")`source`),
            /** The record type. */
            type: field.json(DeclarationReference).immutable().hidden(),
            /** The key at the provider. */
            key: field
                .string(schema.string().min(1))
                .immutable()
                .guard({ read: "inspect" })
                .hidden(),
            /**
             * The last values from the provider, unlisted fields included.
             *
             * Absent for an object that the provider does not have yet.
             */
            values: field.json(schema.jsonObject()).optional().guard({ read: "inspect" }).hidden(),
            /** The provider's version, absent for none. */
            version: field.string().optional().hidden(),
            /** The progress of its creation, absent for none. */
            progress: field.json(RecordProgress).optional().guard({ read: "inspect" }).hidden(),
            /** The time of the first unsent change or of a planned creation, absent for none. */
            changedAt: field.time().optional().hidden(),
            /** The time of the provider's refusal, absent for none. */
            refusedAt: field.time().optional().hidden(),
            /** The reason of the refusal, absent for none and for one of an earlier edition. */
            refusedReason: field.string(RefusalReason).optional().guard({ read: "write" }).hidden(),
            /** The refused values, absent for a deletion. */
            refusedValues: field
                .json(schema.jsonObject())
                .optional()
                .guard({ read: "inspect" })
                .hidden(),
            /** The last time that a listing or an answer had the record. */
            listedAt: field.time().optional().hidden(),
            /** The time of the deletion at the provider, absent for none. */
            goneAt: field.time().optional().hidden(),
        },
        convert: {
            // drop the provider's sentences
            2: { refusedReason: Expression.literal(null) },
        },
        constraints: {
            key: { kind: "index", on: ["source", "key"], unique: true },
            changed: { kind: "index", on: ["source", "changedAt"] },
        },
        access: {
            permissions: {
                list: permission("read"),
                read: through("parent", "read"),
                write: through("parent", "write"),
                control: none(),
                /** Read the private fields, which nobody may. */
                inspect: none(),
            },
            reserved: ["inspect"],
        },
        on: [{ trait: "authored" }],
        traits: [
            nested({
                in: "any",
                add: "control",
                delete: "cascade",
                // block the purge of an object with an unsent deletion
                block: {
                    where: {
                        OR: [
                            { changedAt: { isNotNull: true } },
                            { refusedAt: { isNotNull: true } },
                        ],
                    },
                    reason: t`The account still has it.`,
                },
            }),
        ],
    },
    (method) => ({
        list: method.list(),
        create: method.create({
            permission: "control",
            visibility: "package",
            fields: ["source", "type", "key", "values", "version", "changedAt", "listedAt"],
        }),
        /** Replace some fields completely, as `update` merges JSON. */
        replace: method.mutation({
            permission: "control",
            visibility: "package",
            input: schema.object({
                /** The provider's values. */
                values: schema.jsonObject().exactOptional(),
                /** The provider's version of it. */
                version: schema.string().nullable().exactOptional(),
                /** The progress of its creation. */
                progress: RecordProgress.nullable().exactOptional(),
                /** The time of the first unsent change. */
                changedAt: schema.number().nullable().exactOptional(),
                /** The time of the provider's refusal. */
                refusedAt: schema.number().nullable().exactOptional(),
                /** The reason of the refusal. */
                refusedReason: RefusalReason.nullable().exactOptional(),
                /** The refused values. */
                refusedValues: schema.jsonObject().nullable().exactOptional(),
                /** The last time that a listing had the record. */
                listedAt: schema.number().exactOptional(),
                /** The time of the deletion at the provider. */
                goneAt: schema.number().nullable().exactOptional(),
            }),
        }),
        /** Send a refused change again, from the last step of a creation. */
        retry: method.mutation({
            title: t.context("action")`Check again`,
            failure: t`Could not check again`,
            icon: "refresh-cw",
            permission: "write",
            isPredicted: false,
        }),
        /** Send a refused change again from the first step, which may create a second record. */
        restart: method.mutation({
            title: t.context("action")`Send again`,
            failure: t`Could not send again`,
            icon: "refresh-cw",
            permission: "write",
            isPredicted: false,
        }),
        delete: method.delete({ permission: "control", visibility: "package" }),
    }),
);
/** A row of the record table. */
export type RecordRow = SelectRecord<typeof record.table>;
