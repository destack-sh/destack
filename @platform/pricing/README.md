# @platform/pricing

Price Destack: its plans and the features they grant, the units its usage is billed in, and the list prices of the providers it runs on.

## Overview

`@platform/pricing` is Destack's price list after FinOps FOCUS: plans, features, units, machine sizes, and vendors' list prices.

1. **Plans**: sell `PLANS` of features, each a monthly fee per member with included usage.
2. **Units**: rate each meter's usage in Destack's units with `UNIT_SKUS`.
3. **Machines**: size dedicated `MACHINES`, billed per awake second.
4. **Vendor prices**: keep each provider's SKUs in a `PricingModel`, with its source.

For example, this is how you sell the plans in the platform's stack.

```ts
import { CREDIT_PRICES, PLANS } from "@platform/pricing";
import { defineStack } from "@destack/stack";
import financePackage from "@destack/finance/package";
import { defineCatalog } from "@destack/finance/declare";

// sell the plans in the platform's stack
export const platform = defineStack({
    types: [financePackage],
    sellers: { platform: { provider: "stripe", creditPrices: CREDIT_PRICES } },
    ...defineCatalog(PLANS),
});
```

## Reference

### Plans

Free, Go, Plus and Pro grant features such as `database`, `tenancy` and `customDomains`, each with a value.

```ts
import { customDomains, tenancy } from "@platform/pricing";

// grant every tenancy, and custom domains
export const grants = [tenancy.grant(["shared", "dedicated", "local"]), customDomains.grant(null)];
```

### Units

`UNIT_SKUS` gives each meter its credit price, the same on every host and region, and `PricingModel.price` rates a quantity.

```ts
import { computeOperation } from "@destack/telemetry/meter";
import { UNIT_PRICING } from "@platform/pricing";
import { CLOUDFLARE_PRICING } from "@platform/pricing/cloudflare";

// price a million requests at Cloudflare's prices and at Destack's units
const requests = computeOperation.key({});
export const cost = CLOUDFLARE_PRICING.price(requests, 1_000_000);
export const price = UNIT_PRICING.price(requests, 1_000_000);
```

### Machines

`MACHINE_HOST.quote` finds the cheapest server share with a machine size's resources.

```ts
import { MACHINE_HOST, MACHINES } from "@platform/pricing";

// quote the cheapest server share for a small machine
export const quote = MACHINE_HOST.quote(MACHINES.small);
```

### Vendor prices

A `PricingModel` is a provider's SKUs for each meter, with `price` in US cents.
`refresh` reads Cloudflare's pricing pages, and rewrites its prices and their date.

```sh
bun run refresh
```

## Comparison

### FOCUS

SKUs with list prices, pricing units and sources follow the FinOps FOCUS specification.

| FOCUS                   | `@platform/pricing` | Difference                                                   |
| ----------------------- | ------------------- | ------------------------------------------------------------ |
| `ListUnitPrice` per SKU | vendor prices       | Each records the page it came from and the date it was read. |
| `PricingUnit`           | pricing units       | The same.                                                    |
| billed cost             | Destack's units     | Credits per meter, so a bill is the same on every host.      |
