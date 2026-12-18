import type { Query, Publisher, Subscription } from "@destack/sync";
import type { Feed } from "@destack/sync/dataflow";
import { ObjectConnectionState, type ObjectRemote } from "../replica/remote.ts";
import { Observable } from "../client/observable.ts";

/** A home's feed published to followers in process. */
export const FeedPublisher = {
    /** Publish a feed's pages of each subscription's queries. */
    of(
        feed: Feed,
        queries: (subscription: Subscription) => Readonly<Record<string, Query>>,
    ): Publisher {
        return {
            // stream the queries from the follower's position
            stream: (subscription, signal) =>
                feed.subscribe(queries(subscription), subscription.after, signal),
            // beat the feed when a follower waits for a position, as a real store's request does
            request: async (subscription) => {
                if (subscription.waiting !== undefined) {
                    feed.beat();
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
