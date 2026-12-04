import { t } from "@destack/locale";
import type { MethodInput } from "@destack/object";
import type { price, product, productFeature } from "@destack/finance/object";
import { Fee } from "../price/book.ts";
import {
    bucket,
    compute,
    customDomains,
    customRetention,
    database,
    earlyAccess,
    network,
    support,
    tenancy,
} from "./feature.ts";

/** The credit cents of usage the free plan includes per account each month. */
const FREE_USAGE =
    // add up 1 GB of database, 10 GB of files, 10 GB-hours of compute and a million requests
    40 + 30 + 90 + 90;

/** A plan as the seed sells it: its product, and its prices and grants by key. */
export type Plan = Omit<MethodInput<typeof product, "create">, "spaceId" | "account"> & {
    /** The plan's prices by currency. */
    readonly prices: Readonly<
        Record<string, Omit<MethodInput<typeof price, "create">, "spaceId" | "parent">>
    >;
    /** The plan's feature grants by feature. */
    readonly productFeatures: Readonly<
        Record<string, Omit<MethodInput<typeof productFeature, "create">, "spaceId" | "parent">>
    >;
};

/** Destack's plans by key, cheapest first, each fee per member a round figure in each currency. */
export const PLANS = {
    // free: every account's default, its usage per account included on shared machines, then blocked
    free: {
        name: t.context("title")`Free`,
        description: t`For your first apps, with all of Destack within its included usage.`,
        isDefault: true,
        includedUsage: FREE_USAGE,
        overage: "capped",
        prices: {},
        productFeatures: {
            database: database.grant(null),
            bucket: bucket.grant(null),
            compute: compute.grant(null),
            network: network.grant(null),
            tenancy: tenancy.grant(["shared", "self"]),
            support: support.grant("email"),
        },
    },
    // go: its fee in usage, then capped, with custom retention and early access
    go: {
        name: t.context("title")`Go`,
        description: t`For your everyday stack, with all of Destack, custom retention and early access.`,
        overage: "capped",
        prices: Fee.prices({ USD: 800, CAD: 1100, EUR: 800, CHF: 800, GBP: 800, AUD: 1300 }),
        productFeatures: {
            database: database.grant(null),
            bucket: bucket.grant(null),
            compute: compute.grant(null),
            network: network.grant(null),
            tenancy: tenancy.grant(["shared", "self"]),
            support: support.grant("email"),
            "custom-retention": customRetention.grant(null),
            "early-access": earlyAccess.grant(null),
        },
    },
    // plus: more usage in its fee, then pay as you go, with custom domains
    plus: {
        name: t.context("title")`Plus`,
        description: t`For your daily work, with pay as you go and custom domains.`,
        prices: Fee.prices({ USD: 2000, CAD: 2800, EUR: 2000, CHF: 2000, GBP: 2000, AUD: 3200 }),
        productFeatures: {
            database: database.grant(null),
            bucket: bucket.grant(null),
            compute: compute.grant(null),
            network: network.grant(null),
            tenancy: tenancy.grant(["shared", "self"]),
            support: support.grant("email"),
            "custom-domains": customDomains.grant(null),
            "custom-retention": customRetention.grant(null),
            "early-access": earlyAccess.grant(null),
        },
    },
    // pro: the most usage in its fee, with dedicated machines and priority support
    pro: {
        name: t.context("title")`Pro`,
        description: t`For your critical software, with dedicated machines and priority support.`,
        prices: Fee.prices({ USD: 5000, CAD: 7000, EUR: 5000, CHF: 5000, GBP: 5000, AUD: 8000 }),
        productFeatures: {
            database: database.grant(null),
            bucket: bucket.grant(null),
            compute: compute.grant(null),
            network: network.grant(null),
            tenancy: tenancy.grant(["shared", "dedicated", "self"]),
            support: support.grant("priority"),
            "custom-domains": customDomains.grant(null),
            "custom-retention": customRetention.grant(null),
            "early-access": earlyAccess.grant(null),
        },
    },
} as const satisfies Readonly<Record<string, Plan>>;

/** The contract organisations sign past Pro, its fee a monthly commitment spent on usage. */
export const ENTERPRISE = {
    name: t.context("title")`Enterprise`,
    description: t`For your organisation, with SLAs, onboarding, invoice billing and a data processing agreement.`,
    support: "sla",
    commitment: {
        USD: 100_000,
        CAD: 140_000,
        EUR: 100_000,
        CHF: 100_000,
        GBP: 100_000,
        AUD: 160_000,
    } satisfies Fee,
} as const;
