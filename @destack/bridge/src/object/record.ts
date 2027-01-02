import { none, permission, through } from "@destack/access";
import { space } from "@destack/account/object";
import { Expression, type SelectRecord } from "@destack/db";
import { argument, plural, t } from "@destack/locale";
import { defineObject, field, nested, ObjectFile } from "@destack/object";
import { DeclarationReference } from "@destack/package/declare";
import { schema } from "@destack/schema";
import { ObjectReference } from "@destack/sync";
import { RefusalReason } from "../declare/collection.ts";
import { source } from "./source.ts";

/** The progress of a creation in several steps. */
export const RecordProgress = schema.object({
    /** The progress that the collection returned. */
    state: schema.jsonObject(),
    /** The values sent in the first step. */
    values: schema.jsonObject(),
    /** The number of checks without a confirmation. */
    failures: schema.number().int().nonnegative(),
});
/** The progress of a creation in several steps. */
export type RecordProgress = schema.Infer<typeof RecordProgress>;

/** A provider's record and its link to an object, stored until the object's deletion is sent. */
export const record = defineObject(
    {
        name: "record",
        plural: "records",
        title: t`${plural(argument("count"), { one: "record", other: "records" })}`,
        icon: "database",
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
            /** The progress of its creation. */
            progress: field.json(RecordProgress).optional().guard({ read: "inspect" }).hidden(),
            /** The planned time of the creation, absent once ended. */
            plannedAt: field.time().optional().hidden(),
            /** The time of the first unsent change, or of the next try. */
            changedAt: field.time().optional().hidden(),
            /** The time of the provider's refusal, absent for none. */
            refusedAt: field.time().optional().hidden(),
            /** The reason of the refusal, absent for none and for one of an earlier edition. */
            refusedReason: field.string(RefusalReason).optional().hidden(),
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
        traits: [nested({ in: "any", add: "control", except: "authored" })],
    },
    (method) => ({
        list: method.list(),
        create: method.create({
            permission: "control",
            visibility: "package",
            fields: [
                "source",
                "type",
                "key",
                "values",
                "version",
                "plannedAt",
                "changedAt",
                "listedAt",
            ],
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
                /** The planned time of the creation. */
                plannedAt: schema.number().nullable().exactOptional(),
                /** The time of the first unsent change, or of the next try. */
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
        /** Fetch a file of the record once, and add the file to the object. */
        load: method.mutation({
            title: t.context("action")`Open the file`,
            failure: t`Could not open the file`,
            icon: "file-down",
            permission: "read",
            isHidden: true,
            input: schema.object({
                /** The key of the file in the record. */
                file: schema.string().min(1),
            }),
            output: schema.object({
                /** The file. */
                file: ObjectReference,
            }),
            prepared: schema.object({
                /** The new content, null for a file that the object has. */
                content: ObjectFile.nullable(),
            }),
            isPredicted: false,
        }),
        /** Send a refused change again, a creation from its last step. */
        retry: method.mutation({
            title: t.context("action")`Check again`,
            failure: t`Could not check again`,
            icon: "refresh-cw",
            permission: "write",
            isPredicted: false,
        }),
        /** Send a refused creation again from its first step. */
        restart: method.mutation({
            title: t.context("action")`Send again`,
            failure: t`Could not send again`,
            icon: "rotate-cw",
            permission: "write",
            isPredicted: false,
        }),
        /** Stop a creation before the planned time, or a refused one. */
        cancel: method.mutation({
            title: t.context("action")`Undo`,
            failure: t`Could not undo`,
            icon: "undo-2",
            permission: "write",
            isPredicted: false,
        }),
        delete: method.delete({ permission: "control", visibility: "package" }),
    }),
);
/** A row of the record table. */
export type RecordRow = SelectRecord<typeof record.table>;

/** The creation of a record at the provider. */
export class Creation {
    /** The planned time, null once ended. */
    readonly plannedAt: number | null;
    /** Whether the record has no values of the provider, or none that a person may read. */
    readonly isOpen: boolean;
    /** Whether a step is done at the provider, as far as a person may read. */
    readonly isUnderway: boolean;
    /** The time of the refusal, null for none. */
    readonly refusedAt: number | null;
    /** The reason of the refusal, null for none. */
    readonly refusedReason: RefusalReason | null;

    /** Read the creation of a record. */
    constructor(
        row: Pick<RecordRow, "plannedAt" | "refusedAt" | "refusedReason"> &
            Partial<Pick<RecordRow, "values" | "progress">>,
    ) {
        // read the planned time and the progress
        this.plannedAt = row.plannedAt;
        this.isOpen = (row.values ?? null) === null;
        this.isUnderway = (row.progress ?? null) !== null;

        // read the refusal
        this.refusedAt = row.refusedAt;
        this.refusedReason = row.refusedReason;
    }

    /** Whether the creation has a planned time and no confirmation of the provider. */
    get isPending(): boolean {
        return this.isOpen && this.plannedAt !== null;
    }

    /** Read the status at a time. */
    status(now: number): "planned" | "sending" | "refused" | "unconfirmed" | "done" {
        // read the refusal first, then the planned time
        if (this.refusedAt !== null) {
            return this.refusedReason === "unconfirmed" ? "unconfirmed" : "refused";
        } else if (this.plannedAt === null) {
            return "done";
        } else {
            return this.plannedAt > now ? "planned" : "sending";
        }
    }

    /** Report whether the creation waits for the planned time. */
    isWaiting(now: number): boolean {
        return !this.isUnderway && this.plannedAt !== null && this.plannedAt > now;
    }

    /** Report whether the creation stays refused with a new planned time. */
    isRefusedAt(plannedAt: number | null, now: number): boolean {
        // refuse one that is partly done
        if (this.isUnderway) {
            return true;
        }
        // require a time where the provider may have the record already
        else if (plannedAt === null) {
            return this.refusedReason === "unconfirmed";
        }
        // require a time after the refusal, or after now once stopped
        else {
            return plannedAt <= (this.refusedReason === "stopped" ? now : (this.refusedAt ?? 0));
        }
    }

    /** Report whether a person may stop the creation, by the source. */
    isStoppable(
        now: number,
        owner: Pick<SelectRecord<typeof source.table>, "endedAt" | "suspendedAt"> | undefined,
    ): boolean {
        // wait for the planned time, or for a source that stopped before
        const status = this.status(now);
        const stoppedAt = owner?.endedAt ?? owner?.suspendedAt ?? Infinity;
        const isStopped = this.plannedAt !== null && stoppedAt <= this.plannedAt;
        const isWaiting = status === "planned" || (status === "sending" && isStopped);

        return this.isOpen && !this.isUnderway && (isWaiting || status === "refused");
    }
}
