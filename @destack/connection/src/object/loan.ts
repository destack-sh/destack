import { permission, principal, relation, through, union } from "@destack/access";
import type { SelectRecord } from "@destack/db";
import { argument, plural, t } from "@destack/locale";
import { defineObject, field, nested, propagated } from "@destack/object";
import { schema } from "@destack/schema";
import { ObjectReference } from "@destack/sync";
import { connection, ConnectionLease } from "./connection.ts";

/** The header with the secret of a report. */
export const REPORT_TOKEN = "connection-report-token";

/** The header with the identifier of a report. */
export const REPORT_ID = "connection-report-id";

/** An address that takes reports. */
const ReceiverUrl = schema.url({ protocol: /^https$/u });

/** What a watch gives the provider, null where the provider reports to each address itself. */
const LoanWatch = schema.object({
    /** The receiver at the provider, such as a topic. */
    target: schema.string().min(1).nullable(),
});

/** What a connection lends to one installation, for one person and one object. */
export const loan = defineObject(
    {
        name: "loan",
        plural: "loans",
        title: t`${plural(argument("count"), { one: "loan", other: "loans" })}`,
        fields: {
            /** The installation that borrows it, in any space. */
            borrower: field.subject(principal.installation).immutable().relate("borrower").hidden(),
            /** The installation it is for, the borrower itself for its own use. */
            installation: field
                .subject(principal.installation)
                .immutable()
                .labeled(t.context("label")`app`),
            /** The person it borrows for. */
            person: field
                .reference(principal.user)
                .caller()
                .immutable()
                .relate("person")
                .labeled(t.context("label")`person`),
            /** The object it is for, such as a bridge's installation. */
            object: field.json(ObjectReference).immutable().hidden(),
            /** The scopes it needs of the connection. */
            scopes: field
                .json(schema.array(schema.string().min(1)))
                .immutable()
                .hidden(),
            /** The API it is for, absent for the connection's own. */
            resource: field
                .string(schema.url({ protocol: /^https$/u }))
                .optional()
                .immutable()
                .hidden(),
            /** The account as people know it, such as ada@example.com. */
            title: field.string(schema.string().min(1)).immutable(),
            /** The provider's identifier of the account, absent where it gives none. */
            subject: field.string(schema.string().min(1)).optional().immutable().hidden(),
            /** When its person was last found in the borrower's space. */
            checkedAt: field.time().hidden(),
            /** Where the borrower takes reports of changes, absent for a borrower that does not. */
            receiver: field.string(ReceiverUrl).optional().hidden(),
            /** The secret that each report has, absent without a receiver. */
            token: field.string(schema.string().min(1)).sensitive().optional().hidden(),
            /** When the provider reported a change, absent once the borrower has the report. */
            reportedAt: field.time().optional().hidden(),
        },
        access: {
            permissions: {
                read: union(relation("person"), relation("borrower"), through("parent", "manage")),
                write: relation("person"),
                lease: relation("borrower"),
                end: union(
                    relation("person"),
                    relation("borrower"),
                    through("parent", "manage"),
                    permission("control"),
                ),
                control: through("parent", "control"),
            },
            reserved: ["lease"],
        },
        traits: [nested({ in: connection, add: "manage", delete: "cascade" }), propagated({})],
    },
    (method) => ({
        list: method.list(),
        /** Lend a connection to an installation for the caller. */
        create: method.create({
            permission: "write",
            fields: ["borrower", "installation", "object", "scopes", "resource"],
            isPredicted: false,
        }),
        /** Record a check of its person or a report, as the connection package. */
        update: method.update({
            permission: "control",
            visibility: "package",
            fields: ["checkedAt", "receiver", "token", "reportedAt"],
        }),
        /** Lease the connection's protocol and current credential to the borrower. */
        lease: method.query({
            title: t.context("action")`Lease`,
            isHidden: true,
            permission: "lease",
            output: schema.sensitive(ConnectionLease),
            prepared: schema.sensitive(ConnectionLease),
            isAudited: true,
        }),
        /** Report changes of the account to the borrower, renewed each week. */
        watch: method.mutation({
            permission: "lease",
            input: schema.object({
                /** The address that takes the reports. */
                receiver: ReceiverUrl,
                /** The secret that each report has. */
                token: schema.sensitive(schema.string().min(1)),
            }),
            output: LoanWatch,
            prepared: LoanWatch,
            isPredicted: false,
        }),
        /** End the loan. */
        delete: method.delete({ permission: "end" }),
    }),
);
/** A loan as its table stores it. */
export type Loan = SelectRecord<typeof loan.table>;
