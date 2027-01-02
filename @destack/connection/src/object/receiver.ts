import { none, through } from "@destack/access";
import type { SelectRecord } from "@destack/db";
import { argument, plural, t } from "@destack/locale";
import { defineObject, field, nested } from "@destack/object";
import { schema } from "@destack/schema";
import { loan } from "./loan.ts";

/** The header with the secret of a report. */
export const REPORT_TOKEN = "connection-report-token";

/** The header with the identifier of a report. */
export const REPORT_ID = "connection-report-id";

/** Where the borrower of a loan takes reports of changes. */
export const receiver = defineObject(
    {
        name: "receiver",
        plural: "receivers",
        title: t`${plural(argument("count"), { one: "receiver", other: "receivers" })}`,
        restore: "none",
        fields: {
            /** The address that takes the reports. */
            url: field.string(schema.url({ protocol: /^https$/u })),
            /** The secret that each report has. */
            token: field.string(schema.string().min(1)).sensitive(),
            /** When the account last changed or got a sign-in, absent once the borrower knows. */
            reportedAt: field.time().optional(),
        },
        access: {
            permissions: { read: none(), write: through("parent", "control") },
        },
        traits: [nested({ in: loan, delete: "cascade", add: "control" })],
    },
    (method) => ({
        create: method.create({
            visibility: "package",
            fields: ["url", "token"],
            isPredicted: false,
        }),
        update: method.update({ visibility: "package", fields: ["url", "token", "reportedAt"] }),
        delete: method.delete({ visibility: "package" }),
    }),
);
/** Where the borrower of a loan takes reports of changes. */
export type Receiver = SelectRecord<typeof receiver.table>;
