import type { Query, Publisher, Subscription } from "@destack/sync";
import type { Feed, Stream } from "@destack/sync/dataflow";
import { ObjectConnectionState, type ObjectRemote } from "../replica/remote.ts";
import { Observable } from "../client/observable.ts";

/** A home's feed published to followers in process. */
export const FeedPublisher = {
    /** Publish a feed's pages of each subscription's queries. */
    of(
        feed: Feed,
        queries: (subscription: Subscription) => Readonly<Record<string, Query>>,
    ): Publisher {
        // track open streams by subscription key so requests can reshape them in place
        const streams = new Map<string, Set<Stream>>();

        return {
            // stream the queries from the follower's position
            stream: (subscription, signal) => {
                const key = streamKey(subscription);

                return feed.subscribe(queries(subscription), subscription.after, signal, {
                    opened: (stream) => {
                        let open = streams.get(key);
                        if (open === undefined) {
                            open = new Set();
                            streams.set(key, open);
                        }
                        open.add(stream);
                    },
                    closed: (stream) => {
                        const open = streams.get(key);
                        open?.delete(stream);
                        if (open?.size === 0) {
                            streams.delete(key);
                        }
                    },
                });
            },
            // beat the feed for waits, and reshape open streams for moved parameters
            request: async (subscription) => {
                // beat the feed when a follower waits for a position, as a real store's request does
                if (subscription.waiting !== undefined) {
                    feed.beat();
                }
                // reshape open streams when a follower moves its parameters
                else {
                    const next = queries(subscription);
                    for (const stream of streams.get(streamKey(subscription)) ?? []) {
                        stream.reshape(next, subscription.parameters);
                    }
                }
            },
        };
    },
};

/** A remote in tests: a publisher's pages, and the writes a test takes, refusing the rest. */
export const TestRemote = {
    /** Stream a publisher's pages, and take the given writes. */
    of(
        publisher: Publisher,
        writes: Partial<Pick<ObjectRemote, "push" | "apply" | "call" | "broadcast">> = {},
    ): ObjectRemote {
        return {
            connection: new Observable<ObjectConnectionState>(ObjectConnectionState.online),
            stream: (subscription, signal) => publisher.stream(subscription, signal),
            request: (subscription) => publisher.request(subscription),
            push: writes.push ?? TestRemote.refused("pushes"),
            apply: writes.apply ?? TestRemote.refused("pages"),
            call: writes.call ?? TestRemote.refused("calls"),
            search: TestRemote.refused("searches"),
            broadcast: writes.broadcast ?? TestRemote.refused("events"),
            reconnect: async () => {},
            describe: TestRemote.refused("descriptions"),
            caller: TestRemote.refused("callers"),
            declarations: TestRemote.refused("descriptions"),
            types: TestRemote.refused("descriptions"),
        };
    },

    /** Refuse a kind of write the test takes none of. */
    refused(writes: string): () => Promise<never> {
        return () =>
            Promise.reject(new Error(`'${writes}' are refused: the test remote takes none`));
    },
};

/** Identify one subscriber stream by its replica name, scope and target. */
function streamKey(subscription: Pick<Subscription, "name" | "scope" | "target">): string {
    return `${subscription.name}\0${subscription.scope}\0${subscription.target ?? ""}`;
}
