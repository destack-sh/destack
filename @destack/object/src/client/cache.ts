import { abortable, type Clock } from "@destack/environment";
import type { LogPosition } from "@destack/db";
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
        scope: string | undefined,
    ): string {
        return canonicalize([verb, object.package.id, object.name, scope ?? null, query]);
    }

    /** Follow a query for one reader, sharing the live query under its key, else opening it. */
    subscribe<Value>(key: string, open: () => Subscription<Value>): Subscription<Value> {
        // take the live query, waking an idle one, else open it
        const known = this.#entries.get(key);
        const entry = known ?? new QueryEntry<unknown>(open());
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

    /** Close an idle query and forget it. */
    async #evict(key: string, entry: QueryEntry<unknown>): Promise<void> {
        if (this.#entries.get(key) === entry && entry.readers === 0) {
            this.#clock.clearTimeout(entry.idle);
            this.#entries.delete(key);
            await entry.close();
        }
    }
}

/** One live query its readers share: its subscription, and the value it watched last. */
class QueryEntry<Value> {
    /** The live query. */
    readonly live: Subscription<Value>;
    /** How many readers read it now. */
    readers = 0;
    /** The timer closing it once idle, absent while read. */
    idle: number | undefined;
    /** Stops the watch of the live query. */
    readonly #stopping = new AbortController();
    /** The value watched last, with the position it reflects. */
    #latest: { readonly value: Value; readonly position: LogPosition } | undefined;
    /** How the watch ended: with the live query, or with its failure. */
    #end: "ended" | { readonly error: unknown } | undefined;
    /** Settles at the next value or end. */
    #changed = Promise.withResolvers<void>();
    /** The watch of the live query, absent until a reader watches. */
    #watching: Promise<void> | undefined;

    /** Share a live query. */
    constructor(live: Subscription<Value>) {
        this.live = live;
    }

    /** Read the query for one reader, which closes it with a release. */
    reader(close: () => Promise<void>): Subscription<Value> {
        return {
            ready: this.live.ready,
            read: async () => {
                const latest = this.#latest;

                return latest === undefined ? await this.live.read() : latest.value;
            },
            latest: () => this.#latest,
            watch: (signal) => this.#watch(signal),
            close,
        };
    }

    /** Stop watching and close the live query. */
    async close(): Promise<void> {
        this.#stopping.abort();
        await this.#watching;
        await this.live.close();
    }

    /** Yield the value watched last, then each later one, until aborted or the query ends. */
    async *#watch(
        signal: AbortSignal,
    ): AsyncGenerator<{ readonly value: Value; readonly position: LogPosition }> {
        // start watching the live query with the first reader
        this.#watching ??= this.#follow();

        // yield each value once, failing or ending as the watch did
        let seen: { readonly value: Value; readonly position: LogPosition } | undefined;
        while (!signal.aborted) {
            const latest = this.#latest;
            if (latest !== undefined && latest !== seen) {
                seen = latest;
                yield latest;
            } else if (this.#end === "ended") {
                return;
            } else if (this.#end !== undefined) {
                throw this.#end.error;
            } else {
                await abortable(this.#changed.promise, signal);
            }
        }
        signal.throwIfAborted();
    }

    /** Keep the live query's latest value, waking the readers at each value and at its end. */
    async #follow(): Promise<void> {
        // keep each value
        try {
            for await (const latest of this.live.watch(this.#stopping.signal)) {
                this.#latest = latest;
                this.#wake();
            }
            this.#end = "ended";
        } catch (error: unknown) {
            this.#end = this.#stopping.signal.aborted ? "ended" : { error };
        }
        this.#wake();
    }

    /** Wake the waiting readers. */
    #wake(): void {
        const changed = this.#changed;
        this.#changed = Promise.withResolvers<void>();
        changed.resolve();
    }
}
