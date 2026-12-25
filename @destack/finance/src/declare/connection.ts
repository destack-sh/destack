import { defineConnection } from "@destack/connection/declare";

/** The Stripe API's origin. */
export const STRIPE_API = "https://api.stripe.com";

/** The connection finance calls Stripe through, whose key the egress applies. */
export const stripe = defineConnection({
    name: "stripe",
    title: "Stripe",
    spec: {
        resource: STRIPE_API,
        protocol: { kind: "key", header: "authorization", scheme: "Bearer" },
    },
});
