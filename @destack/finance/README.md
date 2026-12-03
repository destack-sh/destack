# @destack/finance

Sell products with features, bill accounts for subscriptions and usage, and derive their entitlements.

## Overview

`@destack/finance` is Stripe Billing driven by declarations: packages declare features, sellers sell products granting them, and entitlements derive from subscriptions and usage.

1. **Features**: declare the features products grant with `defineFeature`.
2. **Prices**: declare a provider's list price per unit of a meter with `defineSku`.
3. **Catalogs**: declare the products a seller's stack sells with `defineCatalog`.
4. **Purchases**: sell a `subscription` through a `checkout-session` with a `PaymentProvider`, and rate usage into each `charge`.
5. **Entitlements**: decide a use of an account's plan with `Entitlement`.
6. **Testing**: run finance over a test database with `TestFinance`.

For example, this is how you declare a meter and two features, and sell a product granting them.

```ts
import { defineCatalog, defineFeature } from "@destack/finance/declare";
import { t } from "@destack/locale";
import { schema } from "@destack/schema";
import { defineMeter } from "@destack/telemetry/declare";

// declare a meter of API requests
export const requests = defineMeter({
    name: "api.requests",
    description: t`Requests to the API.`,
    aggregation: "sum",
    unit: "request",
    attributes: {},
});

// declare the features products grant
export const calls = defineFeature({
    name: "api.calls",
    description: t`API requests per billing period.`,
    kind: "metered",
    meters: [requests],
    reset: "period",
});
export const support = defineFeature({
    name: "support",
    description: t`The support tier.`,
    kind: "static",
    value: schema.enum(["community", "priority"]),
});

// sell a product granting both
export const catalog = defineCatalog({
    go: {
        name: t`Go`,
        description: t`More room to build.`,
        isDefault: false,
        prices: {
            eur: {
                currency: "EUR",
                unitAmount: 900,
                includedUsage: 900,
                recurring: { interval: "month", intervalCount: 1, usage: "licensed" },
            },
        },
        productFeatures: { calls: calls.grant(10_000), support: support.grant("priority") },
    },
});
```

## Reference

### Features

`defineFeature({ name, description, kind, … })` declares a feature, and `Feature.grant(value)` sets a product's value of it.

```ts
import { defineFeature } from "@destack/finance/declare";
import { t } from "@destack/locale";

// grant access to exports
export const exports = defineFeature({
    name: "exports",
    description: t`Export notes.`,
    kind: "boolean",
});
export const granted = exports.grant(true);
```

A feature's `kind` decides what it grants.

| Kind        | What it grants                 | Fields                                     |
| ----------- | ------------------------------ | ------------------------------------------ |
| `"boolean"` | access alone                   |                                            |
| `"static"`  | a fixed value                  | `value`: the value's schema                |
| `"metered"` | usage up to a limit per period | `meters`, `reset`: `"period"` or `"never"` |

### Prices

`defineSku(definition)` declares a provider's list price per `pricingUnit`, with its `source` and `observedAt`.

```ts
import { defineSku } from "@destack/finance/declare";
import { t } from "@destack/locale";
import { defineMeter } from "@destack/telemetry/declare";

// declare a meter of stored bytes
const stored = defineMeter({
    name: "storage.bytes",
    description: t`Bytes stored, averaged over the month.`,
    aggregation: "average",
    unit: "byte",
    attributes: {},
});

// price R2 storage per GB-month
export const storage = defineSku({
    name: "cloudflare.r2.storage",
    description: t`R2 standard storage, averaged over the month.`,
    provider: "cloudflare",
    service: "R2",
    category: "Storage",
    meter: stored,
    attributes: {},
    pricingUnit: "GB-month",
    unitSize: 1_000_000_000,
    currency: "USD",
    unitAmount: "1.5",
    source: "https://developers.cloudflare.com/r2/pricing/",
    observedAt: "2026-10-06",
});
```

### Catalogs

`defineCatalog(products)` declares a stack's products by name.
Each has a `name`, `description`, `isDefault`, `prices` by key with `currency`, `unitAmount` and `recurring`, and `productFeatures` as grants.

```ts
import { defineCatalog } from "@destack/finance/declare";
import { t } from "@destack/locale";

// offer a free product to every account
export const free = defineCatalog({
    free: {
        name: t`Free`,
        description: t`Start building.`,
        isDefault: true,
        prices: {},
        productFeatures: {},
    },
});
```

### Purchases

A `checkout-session` sends the buyer to the provider's payment page, and the `subscription` follows once they paid.

```ts
import type financePackage from "@destack/finance/package";
import type { AccountReference } from "@destack/account/object";
import type { ObjectClient, ObjectsOf } from "@destack/object/client";
import type { Identifier } from "@destack/schema";
import type { ObjectReference } from "@destack/sync";

/** Open a checkout for a product, answering the payment page. */
export async function checkout(
    client: ObjectClient<ObjectsOf<typeof financePackage>>,
    spaceId: Identifier<"space">,
    account: AccountReference,
    product: ObjectReference,
) {
    return await client.checkoutSession.create({
        spaceId,
        account,
        product,
        currency: "EUR",
        successUrl: "https://example.com/paid",
        cancelUrl: "https://example.com/plans",
    });
}
```

### Entitlements

`Entitlement` decides a use of an account's plan over a database replicating it, at each read.

```ts
import { Entitlement } from "@destack/finance/object";
import type { DatabaseConnection } from "@destack/db/database";
import { PackageId } from "@destack/package";
import type { Identifier } from "@destack/schema";
import { Scope } from "@destack/sync";

/** Decide whether an account's plan lets its spaces use the calls feature now. */
export async function canCall(database: DatabaseConnection, accountId: Identifier<"account">) {
    // decide the feature's use by the account's grants and quotas
    const packageId = PackageId.parse("package-01996ab0-0000-7000-8000-000000000001");
    const feature = { packageId, name: "api.calls" };
    const plan = Entitlement.of(database, accountId, Scope.universe.id);
    const decision = await plan.decide({ kind: "feature", feature }, Date.now());

    return decision.status === "true";
}
```

### Testing

`TestFinance` runs finance over a test database, with Stripe in process.

```ts
import { TestFinance } from "@destack/finance/test";

// open finance, wait for its entitlements, and close it
const finance = await TestFinance.open([]);
await finance.idle();
await finance.close();
```

## Comparison

### Stripe Billing

Products, prices, subscriptions and checkout follow Stripe Billing.

| Stripe Billing      | `@destack/finance`         | Difference                                                   |
| ------------------- | -------------------------- | ------------------------------------------------------------ |
| products and prices | `defineCatalog`            | Declared in a stack.                                         |
| entitlements        | features                   | Packages declare features, and products grant them.          |
| meters              | `defineMeter`, `defineSku` | Usage is rated at the paying account's home, at list prices. |
