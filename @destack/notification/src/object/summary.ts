import { none, through } from "@destack/access";
import { space } from "@destack/account/object";
import { type SelectRecord } from "@destack/db";
import { defineObject, field } from "@destack/object";
import { expiring } from "@destack/object";
import { argument, plural, t } from "@destack/locale";
import { Retention } from "@destack/schema";

/** A home's scheduled summary at one time, which the notifications waiting for it go out in. */
export const summary = defineObject(
    {
        name: "summary",
        plural: "summaries",
        title: t`${plural(argument("count"), { one: "summary", other: "summaries" })}`,
        restore: "none",
        scope: space,
        fields: {
            /** When it goes out. */
            at: field.time().immutable(),
            /** When it went out, absent until then. */
            sentAt: field.time().optional(),
        },
        constraints: {
            at: { kind: "unique", on: ["scope", "at"] },
            unsent: { kind: "index", on: ["sentAt"] },
        },
        access: {
            permissions: { read: through("scope", "read"), write: none() },
        },
        traits: [expiring([{ after: Retention.year, from: "at" }])],
    },
    (method) => ({
        /** Find the summary scheduled at a time, or schedule it. */
        findOrCreate: method.create({ visibility: "package", fields: ["at"] }),
        /** Send it to each summary destination of the notifications waiting for it. */
        send: method.mutation({
            permission: "write",
            visibility: "package",
        }),
    }),
);

/** A summary as its table stores it. */
export type Summary = SelectRecord<typeof summary.table>;
