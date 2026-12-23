import type { ObjectServer } from "@destack/object";
import { checkoutSession, Customer } from "../object/index.ts";
import { Billing } from "./billing.ts";

/** Open checkout sessions at the provider, and settle them. */
export function checkoutSessionServer(billing: Billing): ObjectServer<typeof checkoutSession> {
    return {
        methods: {
            create: {
                authorize: (context) => Customer.require(context.input.account.id, context),
                prepare: (context) => billing.prepareCheckout(context),
                handle: (context, next) => billing.openCheckout(context, next),
                cancel: (context, prepared) => billing.cancelCheckout(context, prepared),
            },
            settle: (context) => Billing.settle(context),
        },
    };
}
