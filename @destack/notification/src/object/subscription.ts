import { space } from "@destack/account/object";
import { intersection, relation, through, permission } from "@destack/access";
import { Expression, type SelectRecord } from "@destack/db";
import { defineObject, field } from "@destack/object";
import { schema } from "@destack/schema";
import { ObjectReference, Subject } from "@destack/sync";
import { nested } from "@destack/object";
import { argument, plural, t } from "@destack/locale";

/** Why a principal hears about an object, as code forges' notification reasons. */
export const REASONS = [
    "author",
    "mention",
    "share",
    "assigned",
    "reminder",
    "requested",
    "participating",
    "subscribed",
] as const;

/** Why a principal hears about an object. */
export type Reason = (typeof REASONS)[number];

/** The reasons that concern a person themselves, not an object they follow or worked on. */
export const PERSONAL_REASONS: readonly Reason[] = [
    "author",
    "mention",
    "share",
    "assigned",
    "reminder",
    "requested",
];

/** How much of an object a subscriber hears. */
export const SUBSCRIPTION_LEVELS = ["all", "participating", "custom", "ignored"] as const;

/** How much of an object a subscriber hears. */
export type SubscriptionLevel = (typeof SUBSCRIPTION_LEVELS)[number];

/** A principal's subscription to an object's notifications. */
export const subscription = defineObject(
    {
        name: "subscription",
        plural: "subscriptions",
        title: t`${plural(argument("count"), { one: "subscription", other: "subscriptions" })}`,
        scope: space,
        fields: {
            /** The subscriber. */
            owner: field.subject().caller(),
            /** Why the principal is subscribed. */
            reason: field.enum(REASONS).default("subscribed" satisfies Reason),
            /** How much of the object and what it holds the principal hears. */
            level: field
                .enum(SUBSCRIPTION_LEVELS)
                .default("participating" satisfies SubscriptionLevel),
            /** The notifications a custom level hears, by name. */
            notifications: field.json(schema.array(schema.string().min(1))).default([]),
            /** When a mute ends, absent while not muted. */
            mutedUntil: field.time().optional(),
            /** The time from which the principal hears the object. */
            since: field.time().hidden(),
        },
        // hear from its creation for the second edition
        convert: { 2: { since: Expression.column("createdAt") } },
        constraints: {
            owner: { kind: "unique", on: ["parent", "owner"] },
        },
        access: {
            permissions: {
                list: permission("write"),
                write: intersection(relation("owner"), through("parent", "subscribe")),
                subscribe: through("parent", "read"),
            },
            reserved: ["write"],
        },
        on: [{ trait: "tracked", by: "read", except: "isSilent" }],
        traits: [nested({ in: "any", add: "subscribe" })],
    },
    (method) => ({
        /** Set the caller's subscription to the parent, creating it once. */
        create: method.create({
            fields: ["level", "notifications", "mutedUntil"],
            isPredicted: false,
        }),
        /** Change the caller's subscription. */
        update: method.update({
            visibility: "package",
            fields: ["level", "notifications", "mutedUntil", "since"],
        }),
        /** Find a principal's subscription to the parent, or subscribe it. */
        findOrCreate: method.create({ permission: "subscribe", visibility: "installation" }),
        list: method.list(),
        delete: method.delete(),
    }),
);

/** A subscription as its table stores it. */
export type Subscription = SelectRecord<typeof subscription.table>;

/** The subscriptions of principals to objects. */
export const Subscription = {
    /** Check whether a subscription reaches a source. */
    reaches(entry: Subscription, declared: readonly ObjectReference[]): boolean {
        const parent = ObjectReference.key(entry.parent);

        return (
            entry.level !== "participating" ||
            declared.some((each) => ObjectReference.key(each) === parent)
        );
    },

    /** Check whether a subscription hears a notification. */
    hears(
        entry: Pick<Subscription, "level" | "notifications" | "mutedUntil" | "since">,
        occurred: { readonly name: string; readonly occurredAt: number },
        level: "participating" | "all",
    ): boolean {
        // skip what occurred before the subscription, or while it was muted
        const from = Math.max(entry.since, entry.mutedUntil ?? 0);
        if (from > occurred.occurredAt) {
            return false;
        }

        // hear by the subscription's level
        switch (entry.level) {
            case "all":
                return true;
            case "participating":
                return level === "participating";
            case "custom":
                return entry.notifications.includes(occurred.name);
            case "ignored":
                return false;
        }
    },

    /** Build the call subscribing a principal to an object for a reason since a time, once. */
    subscribe(host: ObjectReference, owner: Subject, reason: Reason, since: number) {
        return subscription.call("findOrCreate", {
            parent: host,
            owner: Subject.object(owner),
            reason,
            since,
        });
    },
};
