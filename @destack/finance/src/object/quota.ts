import { through, union } from "@destack/access";
import { account, space } from "@destack/account/object";
import type { SelectRecord } from "@destack/db";
import { argument, plural, t } from "@destack/locale";
import { defineObject, field, presentable, tracked } from "@destack/object";
import { defineNotification } from "@destack/notification/declare";
import { DeclarationName, PackageId } from "@destack/package";
import { USAGE_STATES } from "../feature/allowance.ts";
import { NEAR_SHARE } from "./usage.ts";
import { BILLING_PERMISSIONS } from "./billing.ts";

/** An account's usage of a metered feature against its limit, as finance last derived it. */
export const quota = defineObject(
    {
        name: "quota",
        plural: "quotas",
        title: t`${plural(argument("count"), { one: "quota", other: "quotas" })}`,
        scope: space,
        owner: "account",
        fields: {
            /** The account using the feature. */
            account: field.reference(account).relate("account").hidden(),
            /** The package declaring the feature. */
            packageId: field.string(PackageId).hidden(),
            /** The feature's name in its package. */
            feature: field.string(DeclarationName).labeled(t.context("label")`feature`),
            /** The sum of the grants'  limits, unlimited without one. */
            limit: field.integer().optional().hidden(),
            /** The usage within the current period of the grant resetting first. */
            usage: field.number().hidden(),
            /** When the usage resets, absent for usage that never resets. */
            resetAt: field.time().optional().hidden(),
            /** Where the usage stands against the limit and the subscription's budget. */
            state: field.enum(USAGE_STATES).hidden(),
            /** The start of the billing period ending first among the grants granting it. */
            periodStart: field.time().hidden(),
        },
        traits: [presentable({ title: "feature" }), tracked({ by: "read" })],
        constraints: {
            feature: { kind: "index", on: ["account", "packageId", "feature"], unique: true },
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
            permission: "provide",
            visibility: "package",
            fields: [
                "account",
                "packageId",
                "feature",
                "limit",
                "usage",
                "resetAt",
                "state",
                "periodStart",
            ],
        }),
        update: method.update({
            permission: "provide",
            visibility: "package",
            fields: ["limit", "usage", "resetAt", "state", "periodStart"],
        }),
        delete: method.delete({ permission: "provide", visibility: "package" }),
    }),
);
/** An account's usage of a metered feature against its limit. */
export type Quota = SelectRecord<typeof quota.table>;

/** An account's usage of a feature nears its limit. */
export const usageNear = defineNotification({
    name: "usageNear",
    title: t.context("title")`Usage near the limit`,
    description: t`Your account's usage nears its plan's included usage.`,
    icon: "gauge",
    interruption: "timeSensitive",
    content: { title: t`${argument("title")} at ${NEAR_SHARE * 100} percent` },
    summary: t`${plural(argument("count"), { one: "# usage limit", other: "# usage limits" })}`,
    on: {
        object: quota,
        when: { field: "state", is: "near" },
        audience: { kind: "permission", permission: "read", reason: "subscribed" },
    },
});

/** An account's usage of a feature passes its included usage, billing the rest. */
export const usageOver = defineNotification({
    name: "usageOver",
    title: t.context("title")`Usage past the included usage`,
    description: t`Your account's usage passes its plan's included usage and bills at unit prices.`,
    icon: "gauge",
    interruption: "timeSensitive",
    content: { title: t`${argument("title")} past the plan's included usage` },
    summary: t`${plural(argument("count"), { one: "# usage limit", other: "# usage limits" })}`,
    on: {
        object: quota,
        when: { field: "state", is: "over" },
        audience: { kind: "permission", permission: "read", reason: "subscribed" },
    },
});

/** An account's usage of a feature stops at its limit, refusing writes. */
export const usageBlocked = defineNotification({
    name: "usageBlocked",
    title: t.context("title")`Usage stopped at the limit`,
    description: t`Your account's usage stops at its limit until the plan changes or the next period starts.`,
    icon: "gauge",
    interruption: "timeSensitive",
    content: { title: t`${argument("title")} stopped at its limit` },
    summary: t`${plural(argument("count"), { one: "# usage limit", other: "# usage limits" })}`,
    on: {
        object: quota,
        when: { field: "state", is: "blocked" },
        audience: { kind: "permission", permission: "read", reason: "subscribed" },
    },
});
