import { AUDIT_CATEGORIES, AUDIT_OUTCOMES, CallEvent } from "./execution.ts";
import { field } from "../field/field.ts";
import { defineObject } from "../object/object.ts";
import { argument, plural, t } from "@destack/locale";

/** A call executed in a scope: who ran which method on what, and how it ended. */
export const call = defineObject({
    name: "call",
    plural: "calls",
    title: t`${plural(argument("count"), { one: "Call", other: "Calls" })}`,
    storage: {
        kind: "events",
        flush: { maxAge: { hours: 1 }, maxRows: 100_000 },
        retention: { days: 400 },
        delivery: "exactly-once",
        isLocked: true,
        subject: "actor",
        indexes: ["target"],
    },
    fields: {
        /** The ended call, its personal values concealed unless the reader may reveal them. */
        data: field.json(CallEvent).guard({ read: "reveal" }),
        /** The principal that acted, anyone for an unauthenticated caller. */
        actor: field.subject(),
        /** The object type and method, such as page.create. */
        method: field.string(),
        /** The package serving the call. */
        packageId: field.string(),
        /** A write, a read of data, or a refused call. */
        category: field.enum(AUDIT_CATEGORIES),
        /** How the call ended. */
        outcome: field.enum(AUDIT_OUTCOMES),
        /** The identifier of the object the call acts on. */
        target: field.string(),
        /** The type of the object the call acts on. */
        targetType: field.string(),
    },
    access: {
        permissions: ["read", "reveal"],
    },
});
