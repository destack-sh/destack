import { none, through } from "@destack/access";
import { space } from "@destack/account/object";
import type { SelectRecord } from "@destack/db";
import type { Message } from "@destack/message/object";
import { defineObject, field } from "@destack/object";
import { Identifier, Retention, schema } from "@destack/schema";
import { notice } from "./notice.ts";
import { expiring, snoozable } from "@destack/object";
import { argument, plural, t } from "@destack/locale";

/** A person's state of one notice in their home, beside the notice's replica. */
export const notification = defineObject(
    {
        name: "notification",
        plural: "notifications",
        title: t`${plural(argument("count"), { one: "notification", other: "notifications" })}`,
        restore: "none",
        scope: space,
        key: "notice",
        fields: {
            /** The notice whose state it stores, its replica leaving with a revoked share. */
            notice: field.reference(notice, { delete: "keep" }).local().immutable(),
            /** When the person last archived it, back in the inbox once the notice recurs. */
            archivedAt: field.time().optional(),
            /** The occurrence whose delivery it planned last, as its notice's occurrence time. */
            plannedAt: field.time(),
            /** When its delivery decides again, absent once every destination has it. */
            deliveryAt: field.time().optional(),
            /** The destinations its last occurrence reached or skipped, by `Destination.key`. */
            delivered: field.json(schema.array(schema.string().min(1))).default([]),
            /** The scheduled summary it waits for, absent outside one. */
            summaryAt: field.time().optional(),
        },
        constraints: {
            delivery: { kind: "index", on: ["deliveryAt"] },
            summary: { kind: "index", on: ["scope", "summaryAt"] },
        },
        access: {
            permissions: { read: through("scope", "manage"), write: none() },
            reserved: ["read", "write"],
        },
        traits: [
            snoozable({ by: "read" }),
            expiring([{ after: Retention.year, from: "plannedAt" }]),
        ],
    },
    (method) => ({
        /** Create the notification of a notice replica. */
        create: method.create({
            visibility: "package",
            fields: ["notice", "plannedAt", "deliveryAt"],
        }),
        /** Plan its delivery and the summary it waits for, as its controllers do. */
        update: method.update({
            visibility: "package",
            fields: ["plannedAt", "deliveryAt", "delivered", "summaryAt"],
        }),
        /** Deliver its last occurrence to each destination due now, deferring the others. */
        deliver: method.mutation({
            permission: "write",
            visibility: "package",
            prepared: schema.object({
                /** The clients of the devices the person uses now. */
                active: schema.array(schema.identifier("client")),
            }),
        }),
        /** Move every notification waiting for one summary to another, or out of any. */
        reschedule: method.updateMany({
            visibility: "package",
            fields: ["summaryAt"],
            match: ["summaryAt"],
        }),

        /** Move it out of the inbox until the notice occurs again. */
        archive: method.mutation({
            title: t.context("action")`Archive`,
            success: t`${argument("objects")} archived`,
            failure: t`Could not archive ${argument("objects")}`,
            icon: "archive",
            permission: "read",
            inverse: "unarchive",
        }),
        /** Move it back into the inbox. */
        unarchive: method.mutation({
            title: t.context("action")`Unarchive`,
            success: t`${argument("objects")} unarchived`,
            failure: t`Could not unarchive ${argument("objects")}`,
            icon: "archive-arrow-up",
            permission: "read",
            inverse: "archive",
        }),
    }),
);

/** A notification as its table stores it. */
export type Notification = SelectRecord<typeof notification.table>;

/** The notification of a notice, and the person's state it derives against the notice. */
export const Notification = {
    /** Take the notification a message was sent for, absent for another source. */
    from(sent: Pick<Message, "source">): Identifier<"notification"> | undefined {
        const source = sent.source;

        return notification.is(source) ? notification.identifier(source.id) : undefined;
    },

    /** Read a push topic from a notification's 32 hexadecimal digits, as RFC 8030 allows. */
    topic(id: string): string {
        return schema
            .string()
            .length(32)
            .parse(id.slice(id.indexOf("-") + 1).replaceAll("-", ""));
    },
};
