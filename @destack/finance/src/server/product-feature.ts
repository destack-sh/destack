import type { ObjectServer } from "@destack/object";
import { product, productFeature, ProductFeature } from "../object/index.ts";
import type { Metering } from "./metering.ts";

/** Record what each granted feature's declaration grants. */
export function productFeatureServer(metering: Metering): ObjectServer<typeof productFeature> {
    return {
        declaration: {
            // apply after the product
            after: [product],
        },
        methods: {
            create: async (context, next) => {
                // record what the feature's declaration grants beside the grant
                const declared = await ProductFeature.requireGrant(
                    context.input,
                    context,
                    metering.reader(context, context.self),
                    metering.publisher(context),
                );

                return next(context.with({ input: { ...context.input, ...declared } }));
            },
            update: async (context, next) => {
                // record it again, as a later release may grant the feature differently
                const declared = await ProductFeature.requireGrant(
                    { ...context.target, ...context.input },
                    context,
                    metering.reader(context, context.self),
                    metering.publisher(context),
                );

                return next(context.with({ input: { ...context.input, ...declared } }));
            },
        },
    };
}
