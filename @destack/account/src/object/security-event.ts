import { none } from "@destack/access";
import { type SelectRecord } from "@destack/db";
import { argument, plural, t } from "@destack/locale";
import { defineObject, field } from "@destack/object";
import { user } from "./user.ts";

/** The changes to how a person signs in. */
export const SECURITY_EVENTS = [
    "passkey-added",
    "passkey-removed",
    "authenticator-added",
    "authenticator-removed",
    "recovery-codes-renewed",
    "recovery-code-used",
] as const;

/** A change to how a person signs in, deleted once they have an email about it. */
export const securityEvent = defineObject(
    {
        name: "security-event",
        plural: "securityEvents",
        title: t`${plural(argument("count"), { one: "security event", other: "security events" })}`,
        scope: user,
        fields: {
            /** What changed. */
            kind: field.enum(SECURITY_EVENTS),
            /** The title of the changed factor, absent for recovery codes. */
            title: field.string().optional(),
        },
        access: { permissions: { read: none(), create: none(), delete: none() } },
    },
    (method) => ({
        /** Record a change with the calls that make it. */
        create: method.create({
            fields: ["kind", "title"],
            visibility: "package",
            isPredicted: false,
        }),
        /** Delete an event once its email is sent. */
        delete: method.delete({ visibility: "package" }),
    }),
);
/** A change to how a person signs in. */
export type SecurityEvent = SelectRecord<typeof securityEvent.table>;
