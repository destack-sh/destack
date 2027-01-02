import { none, principal, through } from "@destack/access";
import type { SelectRecord } from "@destack/db";
import { argument, plural, t } from "@destack/locale";
import { defineObject, expiring, field, nested } from "@destack/object";
import { type Duration, schema } from "@destack/schema";
import { ObjectReference } from "@destack/sync";
import { integration } from "./integration.ts";

/** How long a watch lasts without a renewal, seven times the daily renewal of a borrower. */
const WATCH_WINDOW: Duration = { days: 7 };

/** An account whose changes an integration reports to a connection. */
export const watch = defineObject(
    {
        name: "watch",
        plural: "watches",
        title: t`${plural(argument("count"), { one: "watch", other: "watches" })}`,
        restore: "none",
        fields: {
            /** The digest of the account, under the keys of the installation. */
            account: field.string(schema.string().min(1)).immutable(),
            /** The installation that has the connection. */
            installation: field.subject(principal.installation).immutable(),
            /** The connection. */
            connection: field.json(ObjectReference).immutable(),
            /** When the connection last renewed the watch. */
            renewedAt: field.time(),
            /** When the provider reported a change, absent once the connection has the report. */
            reportedAt: field.time().optional(),
        },
        constraints: { account: { kind: "index", on: ["account"] } },
        access: {
            permissions: { read: none(), write: through("parent", "manage") },
        },
        traits: [
            nested({ in: integration, delete: "cascade", add: "manage" }),
            expiring([{ after: WATCH_WINDOW, from: "renewedAt" }]),
        ],
    },
    (method) => ({
        create: method.create({
            visibility: "package",
            fields: ["account", "installation", "connection", "renewedAt"],
            isPredicted: false,
        }),
        update: method.update({ visibility: "package", fields: ["renewedAt", "reportedAt"] }),
        delete: method.delete({ visibility: "package" }),
    }),
);
/** An account whose changes an integration reports to a connection. */
export type Watch = SelectRecord<typeof watch.table>;
