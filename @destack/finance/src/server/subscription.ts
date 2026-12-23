import type { ObjectServer } from "@destack/object";
import { Customer, type subscription, Subscription } from "../object/index.ts";
import { Billing } from "./billing.ts";

/** Change subscriptions at the provider, and close their periods. */
export function subscriptionServer(billing: Billing): ObjectServer<typeof subscription> {
    return {
        methods: {
            create: async (call, next) => {
                await Customer.require(call.input.account.id, call);

                return next();
            },
            sync: (call) => Subscription.sync(call),
            closePeriod: {
                prepare: (context) => billing.prepareClose(context),
                handle: (context) => Billing.close(context),
            },
            change: {
                prepare: (context) => billing.prepareChange(context),
                handle: (context) => billing.change(context),
                confirm: (context, work) => billing.confirmChange(context, work),
            },
        },
    };
}
