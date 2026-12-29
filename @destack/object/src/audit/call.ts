import { AUDIT_CATEGORIES, AUDIT_OUTCOMES, JournalEntry } from "./execution.ts";
import { field } from "../field/field.ts";
import { defineObject } from "../object/object.ts";
import { argument, plural, t } from "@destack/locale";
import { Retention } from "@destack/schema";

/** A call executed in a scope. */
export const call = defineObject(
    {
        name: "call",
        plural: "calls",
        title: t`${plural(argument("count"), { one: "call", other: "calls" })}`,
        storage: {
            kind: "events",
            flush: { maxAge: { minutes: 15 }, maxRows: 2000 },
            retention: Retention.year,
            delivery: "exactly-once",
            buffer: "log",
            isLocked: true,
            subject: "actor",
            indexes: ["target"],
        },
        fields: {
            /** The call with its personal values concealed. */
            data: field.json(JournalEntry).guard({ read: "reveal" }),
            /** The principal that acted, anyone for an unauthenticated caller. */
            actor: field.subject(),
            /** The object type and method, such as page.create. */
            method: field.string(),
            /** The package serving the call. */
            packageId: field.string(),
            /** A write, a read of data, or a refused call. */
            category: field.enum(AUDIT_CATEGORIES),
            /** How the call ended. */
            outcome: field.enum(AUDIT_OUTCOMES).optional(),
            /** The identifier of the object the call acts on. */
            target: field.string(),
            /** The type of the object the call acts on. */
            targetType: field.string(),
        },
        access: {
            permissions: ["list", "reveal"],
        },
    },
    (method) => ({ list: method.list(), get: method.get({ permission: "list" }) }),
);
