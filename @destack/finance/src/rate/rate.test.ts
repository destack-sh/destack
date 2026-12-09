import { expect, test } from "@destack/test";
import { defineSku } from "../declare/index.ts";
import { CREDITS, Rate } from "./index.ts";
import { disk, machineSku, storage } from "../../tests/fixture/storage.ts";
import { t } from "@destack/locale";

/** A gigabyte, as storage prices count it. */
const GB = 1_000_000_000;

/** Disk listed at 3 cents a GB-month. */
const listed = defineSku(
    {
        name: "cloudflare.r2.listed",
        description: t`Disk storage at one list price.`,
        provider: "cloudflare",
        service: "R2",
        category: "Storage",
        meter: disk,
        attributes: {},
        pricingUnit: "GB-month",
        unitSize: GB,
        currency: "USD",
        unitAmount: "3",
        source: "https://developers.cloudflare.com/r2/pricing/",
        observedAt: "2026-10-06",
    },
    { package: storage },
);

/** Disk listed at 3 credit-cents a GB-month, priced in each currency by the seller's book. */
const credited = defineSku(
    {
        name: "destack.credited",
        description: t`Disk storage priced in credits.`,
        provider: "cloudflare",
        service: "R2",
        category: "Storage",
        meter: disk,
        attributes: {},
        pricingUnit: "GB-month",
        unitSize: GB,
        currency: CREDITS,
        unitAmount: "3",
        source: "https://destack.sh/pricing",
        observedAt: "2026-10-07",
    },
    { package: storage },
);

test("rate SKU usage", () => {
    // rate usage at a list price and a credit price, billed and not
    const rated = [
        Rate.usage(listed, 500 * GB, true, "1"),
        Rate.usage(listed, GB / 3, true, "1"),
        Rate.usage(listed, 500 * GB, false, "1"),
        Rate.usage(credited, 500 * GB, true, "1.4"),
    ].map((each) => [each.skuPriceId, each.listUnitPrice, each.listCost, each.billedCost]);

    // a third of a GB-month has millionths of its quantity, and a credit at 1.40 Canadian cents prices 3 credit-cents at 4.2 cents
    const priced = `${storage.id}/cloudflare.r2.listed@2026-10-06`;
    expect(rated).toEqual([
        [priced, "3", "1500", "1500"],
        [priced, "3", "0.999999", "0.999999"],
        [priced, "3", "1500", "0"],
        [`${storage.id}/destack.credited@2026-10-07`, "4.2", "2100", "2100"],
    ]);
});

test("cap a line's pricing quantity", () => {
    // rate 14 and 3 hours of a machine capped at 10 hours
    const rated = [Rate.usage(machineSku, 14, true, "1"), Rate.usage(machineSku, 3, true, "1")];

    // price 14 hours as 10, and 3 as 3
    expect(rated.map((each) => [each.pricingQuantity, each.listCost])).toEqual([
        [10, "50"],
        [3, "15"],
    ]);
});
