import type { MethodCall, ObjectServer } from "@destack/object";
import { canonicalize } from "@destack/schema";
import { Subject } from "@destack/sync";
import { NotificationError } from "../error/error.ts";
import { type Subscription, subscription } from "../object/subscription.ts";

/** Serve subscriptions: one per principal and object, paged by object. */
export const subscriptionServer: ObjectServer<typeof subscription> = {
    methods: {
        findOrCreate: async (call, next) => {
            // refuse a principal who cannot read the parent
            const parent = call.requireParent();
            const { input } = call;
            const owner = Subject.parse(input["owner"]);
            const host = call.requireType(parent);
            if (!(await call.permits(owner, host.permission("read"), parent))) {
                throw NotificationError.of(
                    "RECIPIENT_DENIED",
                    `${parent.type} '${parent.id}' is forbidden: unreadable by ${owner.type} '${owner.id}'`,
                );
            }

            // answer the principal's subscription to the parent, or subscribe it
            return (await find(call, owner)) ?? next();
        },
        create: async (call, next) => {
            // read the caller's subscription
            const existing = await find(call, call.caller.subject);
            const settings = {
                level: call.input.level ?? "participating",
                notifications: call.input.notifications ?? [],
                mutedUntil: call.input.mutedUntil ?? null,
            };

            // subscribe the caller from now on
            if (existing === undefined) {
                return next(call.with({ input: { ...call.input, since: call.now } }));
            }
            // answer a subscription with the settings already
            else if (
                existing.level === settings.level &&
                canonicalize(existing.notifications) === canonicalize(settings.notifications) &&
                existing.mutedUntil === settings.mutedUntil
            ) {
                return existing;
            }
            // else change it to the settings, hearing from now on after ignoring
            else {
                const [changed] = await call.mutate(call.caller, [
                    subscription.call("update", {
                        ...subscription.target(existing),
                        ...settings,
                        ...(existing.level === "ignored" ? { since: call.now } : {}),
                    }),
                ]);

                return changed;
            }
        },
    },
};

/** Find a principal's subscription to the call's parent, absent before one. */
async function find(call: MethodCall, owner: Subject): Promise<Subscription | undefined> {
    const parent = call.requireParent();
    const [existing] = await call.read(subscription).findMany({
        where: {
            parent,
            owner: { id: owner.id },
        },
    });

    return existing;
}
