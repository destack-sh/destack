import { schema } from "@destack/schema";

/** One entry per event in time order, new events appended, never cut. */
const feedLayout = schema.object({
    /** The kind. */
    kind: schema.literal("feed"),
});
/** One entry per event in time order. */
export type ObjectFeedLayout = schema.Infer<typeof feedLayout>;

/** One entry per event in time order, new events appended, never cut. */
export const ObjectFeedLayout = Object.assign(feedLayout, {
    /** Extend a list query to read the newest events first, so a limit keeps the latest. */
    query<Query extends { readonly orderBy?: object }>(query: Query): Query {
        return { ...query, orderBy: query.orderBy ?? { time: "desc" } };
    },
});
