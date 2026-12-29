import { defineTable, json, text } from "@destack/db";
import { Caller } from "@destack/access";

/** The callers each scope's home verified for a store, as its checks and predictions decide. */
export const replicaCaller = defineTable(
    "replica_caller",
    {
        /** The scope whose home verified the caller. */
        scope: text("scope").primaryKey(),
        /** The caller the home verified, with its actors, grants and permissions. */
        caller: json("caller", Caller.schema).notNull(),
    },
    {
        snapshot: "none",
        log: {},
    },
);
