import { defineTable, index, integer, text } from "@destack/db";

/** The follower the store itself follows as. */
export const STORE_FOLLOWER = "store";

/** A follower of a shape. */
export const shapeFollower = defineTable(
    "shape_follower",
    {
        /** The shape's scope. */
        scope: text("scope").primaryKey(),
        /** The shape's queries, as canonical JSON. */
        queries: text("queries").primaryKey(),
        /** The principal the rows are read as, as canonical JSON. */
        subject: text("subject").primaryKey(),
        /** The follower: the store itself, a client or a stream. */
        follower: text("follower").primaryKey(),
        /** The expiry in UTC epoch milliseconds, absent until unfollowed. */
        expiresAt: integer("expires_at"),
    },
    {
        snapshot: "none",
        constraints: (row) => [index("shape_follower_expiry").on(row.expiresAt)],
        log: {},
    },
);
