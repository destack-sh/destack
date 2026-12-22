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
    title: t.context("title")`Most of your plan used`,
    description: t`You have used most of what your plan includes.`,
    icon: "gauge",
    interruption: "timeSensitive",
    content: { title: t`You have used ${NEAR_SHARE * 100}% of your ${argument("title")}` },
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
    title: t.context("title")`All of your plan used`,
    description: t`You have used everything in your plan. More costs extra.`,
    icon: "gauge",
    interruption: "timeSensitive",
    content: { title: t`You have used all the ${argument("title")} in your plan` },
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
    title: t.context("title")`Limit reached`,
    description: t`You reached your limit. Change your plan or wait for the next period.`,
    icon: "gauge",
    interruption: "timeSensitive",
    content: { title: t`Limit reached: ${argument("title")} is paused` },
    summary: t`${plural(argument("count"), { one: "# usage limit", other: "# usage limits" })}`,
    on: {
        object: quota,
        when: { field: "state", is: "blocked" },
        audience: { kind: "permission", permission: "read", reason: "subscribed" },
    },
});
