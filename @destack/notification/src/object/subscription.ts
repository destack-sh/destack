import { space } from "@destack/account/object";
import { intersection, relation, through, permission } from "@destack/access";
import { type SelectRecord } from "@destack/db";
import { defineObject, field } from "@destack/object";
import { ObjectReference, Subject } from "@destack/sync";
import { nested } from "@destack/object";
import { argument, plural, t } from "@destack/locale";

/** Why a principal hears about an object, as code forges' notification reasons. */
export const REASONS = ["author", "mention", "assigned", "participating", "subscribed"] as const;

/** Why a principal hears about an object. */
export type Reason = (typeof REASONS)[number];

/** Whether a principal hears about an object, where ignored blocks automatic subscriptions. */
export const SUBSCRIPTION_STATES = ["subscribed", "ignored"] as const;

/** A principal's subscription to an object's notifications. */
export const subscription = defineObject(
    {
        name: "subscription",
        plural: "subscriptions",
        title: t`${plural(argument("count"), { one: "Subscription", other: "Subscriptions" })}`,
        scope: space,
        fields: {
            /** The subscriber. */
            owner: field.subject().caller(),
            /** Why the principal is subscribed. */
            reason: field.enum(REASONS).default("subscribed" satisfies Reason),
            /** Whether the principal hears about the object. */
            state: field.enum(SUBSCRIPTION_STATES).default("subscribed"),
        },
        constraints: {
            owner: { kind: "unique", on: ["parent", "owner"] },
        },
        access: {
            permissions: {
                list: permission("own"),
                own: intersection(relation("owner"), through("parent", "subscribe")),
                subscribe: through("parent", "read"),
            },
        },
        traits: [nested({ in: "any", add: "subscribe" })],
    },
    (method) => ({
        /** Subscribe the caller to the parent, or ignore it, once. */
        create: method.create("own", { fields: ["state"] }),
        /** Move the caller's subscription to another state. */
        update: method.update("own", { visibility: "package", fields: ["state"] }),
        /** Find a principal's subscription to the parent, or subscribe it. */
        findOrCreate: method.create("subscribe", { visibility: "installation" }),
        list: method.list(),
        delete: method.delete("own"),
    }),
);

/** A subscription as its table stores it. */
export type Subscription = SelectRecord<typeof subscription.table>;

/** The subscriptions of principals to objects. */
export const Subscription = {
    /** Build the call subscribing a principal to an object for a reason, once. */
    subscribe(host: ObjectReference, owner: Subject, reason: Reason) {
        return subscription.call("findOrCreate", {
            parent: host,
            owner: Subject.object(owner),
            reason,
        });
    },
};
