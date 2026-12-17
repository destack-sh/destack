import { defineInteraction } from "@destack/scenario";
import { schema } from "@destack/schema";

/** The query sets a feed scenario follows, by the name the feed's tests give them. */
export const QuerySet = schema.enum([
    "filters-windows",
    "snapshot",
    "lookups",
    "everything",
    "discussed",
]);
/** A query set a feed scenario follows. */
export type QuerySet = schema.Infer<typeof QuerySet>;

/** A step of a feed world: rows written to a database, followed by subscribers of a feed. */
export const FeedStep = schema.union([
    // writes
    schema.object({
        /** Write some random projects, tasks and comments. */
        seed: schema.number().int().positive(),
    }),
    schema.object({
        /** File some open tasks in one inbox. */
        file: schema.number().int().positive(),
        /** The project's identity, the tasks in none when absent. */
        project: schema.string().min(1).exactOptional(),
    }),
    schema.object({
        /** Write one random row, until every follower and subscriber has it. */
        write: schema.object({}),
    }),
    schema.object({
        /** Rank a task anew by the write's number, until every follower and subscriber has it. */
        rank: schema.string().min(1),
    }),
    schema.object({
        /** Rename a project back and forth, until every follower and subscriber has it. */
        rename: schema.string().min(1),
    }),
    schema.object({
        /** Comment on one of the first tasks at random, until every follower has it. */
        comment: schema.object({
            /** The tasks the comment picks from. */
            among: schema.number().int().positive(),
        }),
    }),

    // readers
    schema.object({
        /** Start followers of a query set, each with its replica, until each has the rows. */
        follow: QuerySet,
        /** The followers. */
        followers: schema.number().int().positive(),
        /** The distinct audiences the followers fall into, one shared audience when absent. */
        audiences: schema.number().int().positive().exactOptional(),
    }),
    schema.object({
        /** Subscribe to a query set's pages directly, until each subscriber is complete. */
        subscribe: QuerySet,
        /** The subscribers. */
        subscribers: schema.number().int().positive(),
    }),
    schema.object({
        /** Snapshot a query set into a new follower's memory, then stop it. */
        snapshot: QuerySet,
    }),
    schema.object({
        /** Snapshot a query set into a new replica database, or resume one after writes. */
        replicate: QuerySet,
        /** The writes to commit while stopped before resuming a persistent replica. */
        writes: schema.number().int().positive().exactOptional(),
    }),
]);
/** A step of a feed world. */
export type FeedStep = schema.Infer<typeof FeedStep>;

/** An observation of a feed world: the rows a follower or a snapshot holds. */
export const FeedObservation = schema.object({
    /** Count the rows the first follower holds or holds out of date, or the last snapshot held. */
    count: schema.enum(["followed", "stale", "snapshot"]),
});
/** An observation of a feed world. */
export type FeedObservation = schema.Infer<typeof FeedObservation>;

/** The interaction of feed worlds, which the feed's driver plays. */
export const feedInteraction = defineInteraction<FeedStep, FeedObservation, Record<never, never>>({
    name: "feed",
    step: FeedStep,
    observation: FeedObservation,
    globals: schema.object({}),
    runtime: "any",
});
