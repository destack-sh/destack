import { FinanceError } from "../error/error.ts";
import { through, union } from "@destack/access";
import { BILLING_PERMISSIONS } from "./billing.ts";
import { argument, Country, plural, t } from "@destack/locale";
import { account, space } from "@destack/account/object";
import type { Allowance } from "../feature/allowance.ts";
import { quota, type Quota } from "./quota.ts";
import type { SelectRecord } from "@destack/db";
import type { Snapshot } from "@destack/db/database";
import { type IdentifierOf, type MethodCall, defineObject, field } from "@destack/object";
import type { Call, ObjectReference } from "@destack/sync";
import { present, schema, type Identifier } from "@destack/schema";
import type { ReleaseReader } from "../release/reader.ts";
import { Allotment, type Resolution } from "./allotment.ts";
import { Grant } from "./grant.ts";
import type { UsageSeries } from "./usage.ts";

/** The longest name or address line a provider stores. */
const LINE_LENGTH = 200;

/** A postal address invoices and taxes read. */
export const Address = schema.object({
    /** The street and number. */
    line1: schema.string().min(1).max(LINE_LENGTH),
    /** The apartment, suite or building. */
    line2: schema.string().min(1).max(LINE_LENGTH).exactOptional(),
    /** The city or town. */
    city: schema.string().min(1).max(LINE_LENGTH),
    /** The postal code. */
    postalCode: schema.string().min(1).max(LINE_LENGTH).exactOptional(),
    /** The state, province or region. */
    state: schema.string().min(1).max(LINE_LENGTH).exactOptional(),
    /** The country. */
    country: Country,
});

/** A tax identifier of a customer, such as an EU VAT number. */
export const TaxId = schema.object({
    /** The identifier's type, such as eu_vat. */
    type: schema.string().regex(/^[a-z]{2}_[a-z_]+$/u),
    /** The identifier. */
    value: schema.string().min(1).max(LINE_LENGTH),
});

/** An account as a buyer: the details its invoices show. */
export const customer = defineObject(
    {
        name: "customer",
        plural: "customers",
        title: t`${plural(argument("count"), { one: "customer", other: "customers" })}`,
        scope: space,
        owner: "account",
        fields: {
            /** The account the row belongs to. */
            account: field.reference(account).relate("account"),
            /** The address invoices go to. */
            email: field.string(schema.email()).optional(),
            /** The name invoices show. */
            name: field.string(schema.string().min(1).max(LINE_LENGTH)),
            /** The billing address. */
            address: field.json(Address).optional(),
            /** The tax identifiers invoices show. */
            taxIds: field.json(schema.array(TaxId)).default([]),
            /** The provider's identifier of the customer. */
            providerId: field.string().optional(),
        },
        constraints: {
            account: { kind: "index", on: ["account"], unique: true },
            provider: {
                kind: "index",
                on: ["providerId"],
                unique: true,
                where: { providerId: { isNotNull: true } },
            },
        },
        access: {
            permissions: {
                ...BILLING_PERMISSIONS,
                read: union(
                    through("account", "read"),
                    through("account", "serve"),
                    through("account", "sell"),
                ),
            },
            reserved: ["provide"],
        },
    },
    (method) => ({
        create: method.create({
            permission: "bill",
            fields: ["account", "email", "name", "address", "taxIds"],
        }),
        /** Open the customer of an entitled account under the account's name. */
        open: method.create({
            permission: "provide",
            visibility: "package",
            fields: ["account", "name"],
        }),
        /** Record the provider's identifier of the customer. */
        record: method.update({
            permission: "provide",
            visibility: "package",
            fields: ["providerId"],
        }),
        update: method.update({
            permission: "bill",
            fields: ["email", "name", "address", "taxIds"],
        }),
    }),
);
/** A persisted customer. */
export type Customer = SelectRecord<typeof customer.table>;

/** The accounts customers bill. */
export const Customer = {
    /** Resolve each feature an account's grants allow now, with its metered usage. */
    async resolve(
        accountId: IdentifierOf<typeof account>,
        releases: ReleaseReader,
        reader: Pick<Snapshot, "read">,
        events: UsageSeries,
        now: number,
    ): Promise<Resolution[]> {
        // allot each feature of each grant
        const allotments: Allotment[] = [];
        for (const grant of await Grant.list(accountId, now, reader)) {
            const budget = await grant.budget(reader);
            for (const feature of grant.features) {
                const allotment = await grant.allot(
                    accountId,
                    feature,
                    releases,
                    events,
                    now,
                    budget,
                );
                if (allotment !== undefined) {
                    allotments.push(allotment);
                }
            }
        }

        // resolve each feature across its grants
        const grouped = Map.groupBy(allotments, (allotment) => featureKey(allotment));

        return [...grouped.values()].map((granted) => Allotment.resolve(granted));
    },

    /** Derive an account's quota changes from its metered resolutions. */
    async derive(
        owner: ObjectReference & { readonly id: IdentifierOf<typeof account> },
        resolutions: readonly Resolution[],
        reader: Pick<Snapshot, "read">,
        home: string,
    ): Promise<Call[]> {
        // compare each metered resolution with the account's stored quota of its feature
        const meters = resolutions.flatMap((resolved) =>
            resolved.kind === "metered" ? [resolved] : [],
        );
        const stored = await reader.read(quota.table).findMany({ where: { account: owner } });
        const quotas = new Map(stored.map((row) => [featureKey(row), row]));
        const calls: Call[] = [];
        for (const resolved of meters) {
            const { packageId, feature, limit, usage, resetAt, state, periodStart } = resolved;
            const terms = { limit, usage, resetAt, state, periodStart };
            const row = quotas.get(featureKey(resolved));
            if (row === undefined) {
                calls.push(
                    quota.call("create", {
                        ...quota.in(home),
                        account: owner,
                        packageId,
                        feature,
                        ...terms,
                    }),
                );
            } else if (!isSameQuota(row, terms)) {
                calls.push(quota.call("update", { ...quota.target(row), ...terms }));
            }
        }

        // delete the quotas of features no grant meters any more
        const metered = new Set(meters.map((resolved) => featureKey(resolved)));
        for (const row of stored) {
            if (!metered.has(featureKey(row))) {
                calls.push(quota.call("delete", quota.target(row)));
            }
        }

        return calls;
    },

    /** Read an account's customer, opening one under the account's name for an account without. */
    async open(accountId: Identifier<"account">, context: MethodCall): Promise<Customer> {
        // read the account's customer
        const [row] = await context
            .read(customer)
            .findMany({ where: { account: { id: accountId } } });
        if (row !== undefined) {
            return row;
        }

        // open one under the account's name
        const owner = present(
            await context.read(account).findFirst({ where: { id: accountId } }),
            `the account ${accountId}`,
        );
        await context.mutate(context.self, [
            customer.call("open", {
                account: account.reference(owner.scope, owner.id),
                name: owner.name,
            }),
        ]);
        const [opened] = await context
            .read(customer)
            .findMany({ where: { account: { id: accountId } } });

        return present(opened, `the customer of account ${accountId}`);
    },

    /** Require an account's customer before the account subscribes or buys. */
    async require(
        accountId: Identifier<"account">,
        context: Pick<MethodCall, "read">,
    ): Promise<void> {
        const [row] = await context
            .read(customer)
            .findMany({ where: { account: { id: accountId } } });
        if (row === undefined) {
            throw FinanceError.of("CUSTOMER_BLOCKED", "cannot bill: missing customer");
        }
    },
};

/** Key a feature's grant, resolution or quota by its package and name. */
function featureKey(row: Pick<Allowance, "packageId" | "feature">): string {
    return `${row.packageId}/${row.feature}`;
}

/** Report whether a stored quota already holds a resolution's terms. */
function isSameQuota(
    row: Quota,
    terms: Pick<Quota, "limit" | "usage" | "resetAt" | "state" | "periodStart">,
): boolean {
    return (
        row.limit === terms.limit &&
        row.usage === terms.usage &&
        row.resetAt === terms.resetAt &&
        row.state === terms.state &&
        row.periodStart === terms.periodStart
    );
}
