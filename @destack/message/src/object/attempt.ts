import { none, through } from "@destack/access";
import type { SelectRecord } from "@destack/db";
import { defineObject, field } from "@destack/object";
import { Outcome } from "../provider/provider.ts";
import { message } from "./message.ts";
import { nested } from "@destack/object";
import { argument, plural, t } from "@destack/locale";

/** One try of a provider at sending a message. */
export const messageAttempt = defineObject(
    {
        name: "attempt",
        identity: "message-attempt",
        plural: "attempts",
        title: t`${plural(argument("count"), { one: "attempt", other: "attempts" })}`,
        snapshot: "none",
        fields: {
            /** What the provider made of the try. */
            outcome: field.json(Outcome),
        },
        access: {
            permissions: { read: through("parent", "read"), create: none() },
        },
        traits: [nested({ in: message, delete: "cascade", add: "create" })],
    },
    (method) => ({
        /** Record a provider's try, as the message controller does. */
        create: method.create({ visibility: "package" }),
    }),
);
/** A message attempt as its table stores it. */
export type MessageAttempt = SelectRecord<typeof messageAttempt.table>;
