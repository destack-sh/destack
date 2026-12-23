import type { ObjectServer } from "@destack/object";
import { Price, type product, seller } from "../object/index.ts";

/** Refuse prices of a default product, and archive an undeclared one. */
export const productServer: ObjectServer<typeof product> = {
    methods: {
        update: {
            authorize: (context) =>
                Price.requireNone({ ...context.target, ...context.input }, context),
        },
    },
    declaration: {
        // apply after the seller its prices check against
        after: [seller],
        // archive a product its stack stops declaring
        retire: "archived",
    },
};
