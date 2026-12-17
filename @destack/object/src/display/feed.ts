import { schema } from "@destack/schema";

/** One entry per event in time order, new events appended, never cut. */
const feedDisplay = schema.object({
    /** The kind. */
    kind: schema.literal("feed"),
});
/** One entry per event in time order. */
export type ObjectFeedDisplay = schema.Infer<typeof feedDisplay>;

/** One entry per event in time order, new events appended, never cut. */
export const ObjectFeedDisplay = Object.assign(feedDisplay, {
    /** Extend a list query to read the newest events first, so a limit keeps the latest. */
    query<Query extends { readonly orderBy?: object }>(query: Query): Query {
        return { ...query, orderBy: query.orderBy ?? { time: "desc" } };
    },
});
