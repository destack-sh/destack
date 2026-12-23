import type { ObjectServer } from "@destack/object";
import { Table } from "@destack/db";
import { price, Price, product } from "../object/index.ts";
import type { Metering } from "./metering.ts";

/** Check the terms of new prices, and archive an undeclared one. */
export function priceServer(metering: Metering): ObjectServer<typeof price> {
    return {
        methods: {
            create: {
                authorize: (context) =>
                    Price.require(
                        context.input.parent.id,
                        Price.terms(Table.parse(price.table, context.input)),
                        context,
                        metering.reader(context, context.self),
                    ),
            },
        },
        declaration: {
            // apply after the product, and archive a price its stack stops declaring
            after: [product],
            retire: "archived",
        },
    };
}
