import type * as dataflow from "@destack/sync/dataflow";

/** What a client replicates and follows. */
export interface ClientInspection {
    /** The scope whose objects it replicates. */
    readonly scope: string;
    /** The rows its replica has, by object type name. */
    readonly rows: Readonly<Record<string, number>>;
    /** The most object rows the replica stores, absent for no limit. */
    readonly storage?: { readonly rows: number };
    /** The queries the store follows, open, lapsing and kept forever. */
    readonly followed: readonly {
        /** The query's name. */
        readonly name: string;
        /** The follower: live queries, ones kept forever, or a stream. */
        readonly follower: string;
        /** The time the follow lapses, in UTC epoch milliseconds, null while followed. */
        readonly expiresAt: number | null;
    }[];
    /** The replica of the scope. */
    readonly replica: dataflow.ReplicaInspection;
    /** The queued mutations by outcome. */
    readonly mutations: {
        /** The mutations waiting for the server, by identifier in order. */
        readonly pending: readonly string[];
        /** The mutations the server executed. */
        readonly executed: number;
        /** The mutations the server rejected. */
        readonly rejected: number;
    };
    /** The local feed serving live queries. */
    readonly feed: dataflow.FeedInspection;
}
