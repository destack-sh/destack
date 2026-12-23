import { EVERY_SCOPE } from "@destack/object";
import { customerServer } from "./customer.ts";
import { FinanceError } from "../error/error.ts";
import { chargeServer } from "./charge.ts";
import { checkoutSessionServer } from "./checkout-session.ts";
import { priceServer } from "./price.ts";
import { productServer } from "./product.ts";
import { productFeatureServer } from "./product-feature.ts";
import { sellerServer } from "./seller.ts";
import { subscriptionServer } from "./subscription.ts";
import { account, machine } from "@destack/account/object";
import { Scope } from "@destack/sync";
import { Billing } from "./billing.ts";
import type { Metering } from "./metering.ts";
import type { ServerDefinition } from "@destack/object/server";
import type { ServerContext } from "@destack/object/workload";
import { stripeWebhook } from "../declare/webhook.ts";
import type financePackage from "../package.ts";
import { type PaymentProvider, ProviderEvent } from "../provider/provider.ts";
import { WebhookServer } from "@destack/workflow/server";

/** Serve finance in a home: its objects, the provider's webhook and what they follow. */
export function serveFinance(
    home: string,
    metering: Metering,
    charging: PaymentProvider | undefined,
    server: Pick<ServerContext, "resources">,
): ServerDefinition<typeof financePackage> {
    // take the provider's verified deliveries, and refuse them without a provider
    const billing = new Billing(charging, home);
    const webhook =
        charging === undefined
            ? undefined
            : new WebhookServer(
                  stripeWebhook,
                  (delivery, store) => ProviderEvent.receive(home, charging, delivery, store),
                  server,
              ).fetch;

    return {
        objects: {
            seller: sellerServer(billing),
            product: productServer,
            productFeature: productFeatureServer(metering),
            price: priceServer(metering),
            subscription: subscriptionServer(billing),
            checkoutSession: checkoutSessionServer(billing),
            customer: customerServer(home, metering),
            charge: chargeServer(home, metering),
        },

        mounts: {
            stripe:
                webhook ??
                (async () => {
                    throw FinanceError.of(
                        "PROVIDER_BLOCKED",
                        "cannot bill: missing payment provider",
                    );
                }),
        },

        // follow every account and machine from the universe
        // TODO #Architecture: follow a seller's buyers alone once sellers beside the platform sell, standing their rows on each call
        follows: [account, machine],
        shapes: [
            {
                scope: Scope.universe.id,
                queries: [
                    account.query({ scope: EVERY_SCOPE }),
                    machine.query({ scope: EVERY_SCOPE }),
                ],
            },
        ],
    };
}
