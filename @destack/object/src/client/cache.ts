import type { Clock } from "@destack/environment";
import { canonicalize, Duration } from "@destack/schema";
import type { ObjectType } from "../object/object.ts";
import type { ObjectQueryInput } from "../replica/replica.ts";
import type { Subscription } from "./query.ts";

/** The most closed queries a replica keeps live: about 1 MB per 1,000 rows, 64 MB at most. */
const IDLE_QUERIES = 64;

/** The live queries of a replica, shared by their readers and kept live a while after the last. */
export class QueryCache {
    /** The clock the idle queries close on. */
    readonly #clock: Clock;
    /** How long a query stays live after its last reader. */
    readonly #ttl: Duration;
    /** The live queries by key, the least recently closed idle one first. */
    readonly #entries = new Map<string, QueryEntry<unknown>>();

    /** Keep live queries on a clock, each for a time to live after its last reader. */
    constructor(clock: Clock, ttl: Duration) {
        this.#clock = clock;
        this.#ttl = ttl;
    }

    /** Read the key of a live read of a type's query in a scope. */
    static key(
        verb: "rows" | "results",
        object: ObjectType,
        query: Omit<ObjectQueryInput, "object" | "package">,
    ): string {
        return canonicalize([verb, object.package.id, object.name, query]);
    }

    /** Follow a query for one reader, sharing the live query under its key, else opening it. */
    subscribe<Value>(key: string, open: () => Subscription<Value>): Subscription<Value> {
        // take the live query, waking an idle one, else open it
        const known = this.#entries.get(key);
        const entry: QueryEntry<unknown> =
            known ?? new QueryEntry<unknown>(open(), () => this.#forget(key, entry));
        this.#entries.delete(key);
        this.#entries.set(key, entry);
        this.#clock.clearTimeout(entry.idle);
        entry.idle = undefined;
        entry.readers += 1;

        // let go once per reader
        let isClosed = false;
        const close = async () => {
            if (!isClosed) {
                isClosed = true;
                await this.#release(key, entry);
            }
        };

        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- one key reads one value type
        return entry.reader(close) as Subscription<Value>;
    }

    /** Close every live query. */
    async close(): Promise<void> {
        // forget every query, stop its timer, then close it
        const entries = [...this.#entries.values()];
        this.#entries.clear();
        for (const entry of entries) {
            this.#clock.clearTimeout(entry.idle);
        }
        await Promise.all(entries.map((entry) => entry.close()));
    }

    /** Count a reader out, keeping the query live for its time to live after the last. */
    async #release(key: string, entry: QueryEntry<unknown>): Promise<void> {
        // keep it while others read it
        entry.readers -= 1;
        if (entry.readers > 0) {
            return;
        }

        // close a failed query, which the cache forgot
        if (this.#entries.get(key) !== entry) {
            await entry.close();

            return;
        }

        // close it now without a time to live
        const ttl = Duration.milliseconds(this.#ttl);
        if (ttl === 0) {
            await this.#evict(key, entry);

            return;
        }

        // close it after its time to live, and the oldest idle ones past the bound now
        entry.idle = this.#clock.setTimeout(
            () => void this.#evict(key, entry).catch(reportError),
            ttl,
        );
        const idle = [...this.#entries].filter(([, each]) => each.readers === 0);
        await Promise.all(
            idle
                .slice(0, Math.max(0, idle.length - IDLE_QUERIES))
                .map(([oldest, each]) => this.#evict(oldest, each)),
        );
    }

    /** Forget a failed query, which its next reader opens again. */
    #forget(key: string, entry: QueryEntry<unknown>): void {
        if (this.#entries.get(key) === entry) {
            this.#clock.clearTimeout(entry.idle);
            this.#entries.delete(key);
            if (entry.readers === 0) {
                entry.close().catch(reportError);
            }
        }
    }

    /** Close an idle query and forget it. */
    async #evict(key: string, entry: QueryEntry<unknown>): Promise<void> {
        if (this.#entries.get(key) === entry && entry.readers === 0) {
            this.#clock.clearTimeout(entry.idle);
            this.#entries.delete(key);
            await entry.close();
        }
    }
}

/** One live query its readers share, read from its first observer until closed. */
class QueryEntry<Value> {
    /** The live query. */
    readonly live: Subscription<Value>;
    /** How many readers read it now. */
    readers = 0;
    /** The timer closing it once idle, absent while read. */
    idle: number | undefined;
    /** Stops the listen that keeps the query read while idle, absent until the first observer. */
    #stop: (() => void) | undefined;
    /** Tell the cache the query failed. */
    readonly #failed: () => void;
    /** The end of its close, absent until then. */
    #closed: Promise<void> | undefined;

    /** Share a live query, telling once it fails. */
    constructor(live: Subscription<Value>, failed: () => void) {
        this.live = live;
        this.#failed = failed;
        live.ready.catch(failed);
    }

    /** Read the query for one reader, which closes it with a release. */
    reader(close: () => Promise<void>): Subscription<Value> {
        const { live } = this;

        return {
            ready: live.ready,
            read: async () => {
                // reuse a complete value the query took, else read it
                const latest = live.latest();

                return latest?.isComplete === true ? latest.value : await live.read();
            },
            latest: live.latest,
            listen: (observer) => {
                // keep the query read from the first observer on
                this.#stop ??= live.listen({
                    next: () => undefined,
                    error: () => this.#failed(),
                    complete: () => undefined,
                });

                return live.listen(observer);
            },
            close,
        };
    }

    /** Stop reading and close the live query, once. */
    async close(): Promise<void> {
        this.#stop?.();
        await (this.#closed ??= this.live.close());
    }
}
