import * as db from "@destack/db";
import { type Scheduler, abortable } from "@destack/environment";
import { canonicalize, mapValues, present } from "@destack/schema";
import * as sync from "@destack/sync";
import type { ObjectType } from "../object/object.ts";
import type { ObjectQueryInput } from "../replica/replica.ts";
import { RelationName } from "../query/name.ts";
import type { FindResult } from "../query/item.ts";
import { relateItems } from "../query/item.ts";
import { Chunk } from "../text/chunk.ts";
import { CHUNKS } from "../text/table.ts";
import type { Observable } from "./observable.ts";
import type { ObjectConnectionState } from "../replica/remote.ts";

/** The value a query reads. */
export type QueryValue<Query> = Query extends Watched<infer Value> ? Value : never;

/** What yields a value at each change until aborted: an object query, or a subscription. */
export interface Watched<Value> {
    /** Yield the value at each change until the signal aborts. */
    readonly watch: (signal: AbortSignal) => AsyncIterable<Value>;
}

/** A lazy read of an object type's objects: read once when awaited, live when subscribed. */
export class ObjectQuery<Value, Read = unknown> implements PromiseLike<Value> {
    /** The queried object type. */
    readonly object: ObjectType;
    /** The query in its open form. */
    readonly options: Omit<ObjectQueryInput, "object" | "package">;
    /** Whether the remote that makes the query whole answers now. */
    readonly connection: Observable<ObjectConnectionState>;
    /** The shape of a plain read into the value. */
    readonly #shape: ObjectQueryShape<Value, Read>;
    /** Follow the plain reads live. */
    readonly #follow: () => Subscription<Read>;
    /** Read once, plain. */
    readonly #once: () => Promise<Read>;

    /** Describe a read of one type: its plain reads live and once, and the shape of each. */
    private constructor(
        object: ObjectType,
        options: Omit<ObjectQueryInput, "object" | "package">,
        connection: Observable<ObjectConnectionState>,
        follow: () => Subscription<Read>,
        shape: (read: Read) => Value,
        once: () => Promise<Read>,
    ) {
        // keep what the query reads, through which remote, and how it reads and shapes
        this.object = object;
        this.options = options;
        this.connection = connection;
        this.#shape = { of: shape };
        this.#follow = follow;
        this.#once = once;
    }

    /** Describe a read of one type by how it follows live and reads once, by default once ready. */
    static of<Read>(
        object: ObjectType,
        options: Omit<ObjectQueryInput, "object" | "package">,
        connection: Observable<ObjectConnectionState>,
        follow: () => Subscription<Read>,
        once: () => Promise<Read> = async () => await Subscription.read(follow()),
    ): ObjectQuery<Read, Read> {
        return new ObjectQuery(object, options, connection, follow, (read) => read, once);
    }

    /** The query of the plain reads alone, which cross from a server render to its page. */
    get plain(): ObjectQuery<Read, Read> {
        const { object, options, connection } = this;

        return new ObjectQuery(
            object,
            options,
            connection,
            this.#follow,
            (read) => read,
            this.#once,
        );
    }

    /** Shape the query's value further, over the same plain reads. */
    map<Shaped>(shape: (value: Value) => Shaped): ObjectQuery<Shaped, Read> {
        const { object, options, connection } = this;
        const shaped = (read: Read) => shape(this.shape(read));

        return new ObjectQuery(object, options, connection, this.#follow, shaped, this.#once);
    }

    /** Report whether another query reads the same type, options and remote. */
    isSame(other: ObjectQuery<unknown>): boolean {
        return (
            this.object === other.object &&
            this.connection === other.connection &&
            canonicalize(this.options) === canonicalize(other.options)
        );
    }

    /** Shape a plain read of the query into its value. */
    shape(read: Read): Value {
        return this.#shape.of(read);
    }

    /** Follow the query live until closed. */
    subscribe(): Subscription<Value> {
        return Subscription.map(this.#follow(), (read) => this.shape(read));
    }

    /** Read the query once. */
    then<Fulfilled = Value, Rejected = never>(
        fulfilled?: ((value: Value) => Fulfilled | PromiseLike<Fulfilled>) | null,
        rejected?: ((reason: unknown) => Rejected | PromiseLike<Rejected>) | null,
    ): PromiseLike<Fulfilled | Rejected> {
        return this.#once()
            .then((read) => this.shape(read))
            .then(fulfilled, rejected);
    }

    /** Read the query's value once it is ready, then at every change until aborted. */
    async *watch(signal: AbortSignal): AsyncGenerator<Value> {
        const live = this.subscribe();
        try {
            // wait for the replica to have the query
            await abortable(live.ready, signal);
            yield* Subscription.values(live, signal);
        } finally {
            await live.close();
        }
    }

    /** Select and nest each read item of a compiled query as its open form asks. */
    static nest(
        items: Subscription<readonly sync.Item[]>,
        compiled: sync.Query,
        options: Omit<ObjectQueryInput, "object" | "package">,
        objects: readonly ObjectType[],
    ): Subscription<readonly FindResult[]> {
        const select = ObjectQuery.selecting(options, objects);

        return Subscription.map(items, (read) => read.map((item) => select(item, compiled)));
    }

    /** Select a query's items, reusing each unchanged item's object across reads. */
    static selecting(
        options: db.FindOptions,
        objects: readonly ObjectType[],
    ): (item: sync.Item, query: sync.Query) => FindResult {
        const selected = new WeakMap<sync.Item, FindResult>();

        return (item, query) => {
            // reuse the selection of an unchanged item
            const known = selected.get(item);
            if (known !== undefined) {
                return known;
            }

            // select a new item once
            const created = ObjectQuery.select(item, options, query, objects);
            selected.set(item, created);

            return created;
        };
    }

    /** Select the fields, texts and each relation's selected items, as the query relates. */
    static select(
        item: sync.Item,
        options: db.FindOptions,
        query: sync.Query,
        objects: readonly ObjectType[],
    ): FindResult {
        // take the selected columns, the identifier every found object carries, and every extra
        const columns = options.columns ?? {};
        const extras = options.extras ?? {};
        const isPicked = Object.values(columns).includes(true);
        const isSelected = (name: string) =>
            name === "id" || (isPicked ? columns[name] === true : columns[name] !== false);
        const fields = Object.entries(query.table[db.TABLE].record(item.row)).filter(
            ([name]) => Object.hasOwn(extras, name) || isSelected(name),
        );

        // join a text owner's chunks into its selected texts
        const owner = objects.find((object) => object.table === query.table);
        const chunks = Chunk.included(item.with[CHUNKS]?.map((entry) => entry.row));
        const texts =
            owner === undefined || owner.text.length === 0
                ? []
                : Object.entries(Chunk.text(owner, chunks)).filter(([name]) => isSelected(name));

        // nest each relation's items, one item or null for a one relation, a reference's in its place
        const relations = db.FindOptions.includes(options).map(
            ([name, relation]): [string, FindResult[string]] => {
                // take the type's relation holding the row, for a reference to several types
                const variants = RelationName.within(query, name);
                const nested =
                    variants.find((each) => (item.with[each] ?? []).length > 0) ??
                    present(variants[0], `a relation of include '${name}'`);
                const include = sync.included(query, nested);
                const selected = (item.with[nested] ?? []).map((entry) =>
                    ObjectQuery.select(entry, relation, include.query, objects),
                );

                return [name, relateItems(include.relation, selected)];
            },
        );

        return Object.fromEntries([...fields, ...texts, ...relations]);
    }
}

/** A query's shape of its plain reads, a method so a query of narrower reads stays assignable. */
interface ObjectQueryShape<Value, Read> {
    /** Shape a plain read into the value. */
    of(read: Read): Value;
}

/** A query's value at a position of the replica, complete once the replica has the query. */
export interface QuerySnapshot<Value> {
    /** The query's value. */
    readonly value: Value;
    /** The replica's position the value reflects. */
    readonly position: db.LogPosition;
    /** Whether the replica had the query whole at the position. */
    readonly isComplete: boolean;
}

/** A query a client follows on its replica until closed, predictions included. */
export interface Subscription<Value> {
    /** Settles once the replica has the query, or once the query closes. */
    readonly ready: Promise<void>;
    /** Read the query's value: its items with their includes, or its groups when aggregating. */
    readonly read: () => Promise<Value>;
    /** Read the value the client has now, with its position, absent before its first value. */
    readonly latest: () => QuerySnapshot<Value> | undefined;
    /** Yield the query's value at each decision until aborted. */
    readonly watch: (signal: AbortSignal) => AsyncGenerator<QuerySnapshot<Value>>;
    /** Stop following the query. */
    readonly close: () => Promise<void>;
}

/** The verbs of subscriptions: read once, count, shape and combine. */
export const Subscription = {
    /** Count a subscription as the world's work until its first value or its close. */
    counted<Value>(live: Subscription<Value>, scheduler: Scheduler): Subscription<Value> {
        const first = Promise.withResolvers<void>();
        scheduler.task(async () => first.promise).catch(reportError);

        return {
            ready: live.ready,
            read: live.read,
            latest: live.latest,
            async *watch(signal) {
                // stop counting at the first value, or once it ends without one
                try {
                    for await (const value of live.watch(signal)) {
                        first.resolve();
                        yield value;
                    }
                } finally {
                    first.resolve();
                }
            },
            close: async () => {
                first.resolve();
                await live.close();
            },
        };
    },

    /** Read a subscription once it is ready, and close it. */
    async read<Value>(live: Subscription<Value>): Promise<Value> {
        try {
            await live.ready;

            return await live.read();
        } finally {
            await live.close();
        }
    },

    /** Yield a subscription's value at each change, without its positions, until aborted. */
    async *values<Value>(live: Subscription<Value>, signal: AbortSignal): AsyncGenerator<Value> {
        let last: { readonly value: Value } | undefined;
        for await (const { value } of live.watch(signal)) {
            if (last === undefined || value !== last.value) {
                last = { value };
                yield value;
            }
        }
    },

    /** Read independent queries' latest values together at any one's change, until one ends. */
    async *latest<const Queries extends Readonly<Record<string, Watched<unknown>>>>(
        queries: Queries,
        signal: AbortSignal,
    ): AsyncGenerator<{ readonly [Key in keyof Queries]: QueryValue<Queries[Key]> }> {
        // watch each query, keeping its latest value and waking at each change
        const count = Object.keys(queries).length;
        const latest = new Map<string, unknown>();
        const stopped = new AbortController();
        const watching = AbortSignal.any([signal, stopped.signal]);
        let changed = Promise.withResolvers<void>();
        let end: { readonly error: unknown } | "ended" | undefined;
        const watched = Promise.all(
            Object.entries(queries).map(async ([key, query]) => {
                // keep each value, and record how the first watch to stop stopped
                try {
                    for await (const value of query.watch(watching)) {
                        latest.set(key, value);
                        changed.resolve();
                    }
                    end ??= "ended";
                } catch (error: unknown) {
                    end ??= { error };
                }
                changed.resolve();
            }),
        );

        // yield every query's latest value once each has one, until one watch stops
        try {
            while (!signal.aborted) {
                await abortable(changed.promise, signal);
                changed = Promise.withResolvers<void>();

                // fail with a watch's failure
                if (typeof end === "object") {
                    throw end.error;
                }
                // end once a watch ends, as it does when its replica closes
                else if (end === "ended") {
                    return;
                }
                // yield once every query has a value
                else if (latest.size === count) {
                    yield mapValues<
                        Queries,
                        { readonly [Key in keyof Queries]: QueryValue<Queries[Key]> }
                    >(queries, (_query, key) => latest.get(key));
                }
            }
            signal.throwIfAborted();
        } finally {
            stopped.abort();
            await watched;
        }
    },

    /** Answer one value read at a log position, which never changes. */
    once<Value>(value: Promise<Value>, position: db.LogPosition): Subscription<Value> {
        // leave the read's failure to its readers
        let current: QuerySnapshot<Value> | undefined;
        const read = value.then(
            (settled) => (current = { value: settled, position, isComplete: true }),
        );
        read.catch(() => undefined);

        return {
            ready: read.then(() => undefined),
            read: async () => (await read).value,
            latest: () => current,
            async *watch(signal) {
                // yield the value, then wait until aborted
                yield await read;
                await new Promise((resolve) => {
                    signal.addEventListener("abort", resolve, { once: true });
                });
            },
            close: async () => undefined,
        };
    },

    /** Follow a subscription that opens later, once its opening resolves. */
    defer<Value>(open: () => Promise<Subscription<Value>>): Subscription<Value> {
        // open it once, leaving its failure to its readers
        let current: Subscription<Value> | undefined;
        const opening = open().then((live) => (current = live));
        opening.catch(() => undefined);

        return {
            ready: opening.then(async (live) => await live.ready),
            read: async () => await (await opening).read(),
            latest: () => current?.latest(),
            async *watch(signal) {
                yield* (await opening).watch(signal);
            },
            close: async () => await (await opening).close(),
        };
    },

    /** Follow a subscription, and another that opens while a value of the first is nothing. */
    either<Value>(
        live: Subscription<Value>,
        isNothing: (value: Value) => boolean,
        open: () => Promise<Subscription<Value> | undefined>,
    ): Subscription<Value> {
        // keep the others open to close with the first
        const closing = new AbortController();
        const others = new Set<Subscription<Value>>();
        const openOther = async () => {
            const other = await open();
            if (other !== undefined) {
                others.add(other);
            }

            return other;
        };

        return {
            ready: live.ready,
            read: async () => {
                // read the other only where the first has nothing
                const value = await live.read();
                const other = isNothing(value) ? await openOther() : undefined;

                return other === undefined ? value : await other.read();
            },
            latest: () => {
                // take the first's value unless it is nothing, as the other's opens later
                const latest = live.latest();

                return latest === undefined || isNothing(latest.value) ? undefined : latest;
            },
            watch: (signal) => watchEither(live, isNothing, openOther, signal),
            close: async () => {
                closing.abort();
                await Promise.all([live, ...others].map((each) => each.close()));
            },
        };
    },

    /** Shape each read of a subscription into a value. */
    map<Read, Value>(live: Subscription<Read>, shape: (read: Read) => Value): Subscription<Value> {
        // shape each read once, as the latest value and the watch read the same reads
        const shaped = Subscription.memoize(shape);

        return {
            ready: live.ready,
            read: async () => shaped(await live.read()),
            latest: () => {
                const latest = live.latest();

                return latest === undefined
                    ? undefined
                    : { ...latest, value: shaped(latest.value) };
            },
            watch: (signal) => Subscription.watched(live, shaped, signal),
            close: () => live.close(),
        };
    },

    /** Shape a read again only once it changed, returning the last value for the same read. */
    memoize<Read, Value>(shape: (read: Read) => Value): (read: Read) => Value {
        let last: { readonly read: Read; readonly value: Value } | undefined;

        return (read) => {
            if (last === undefined || last.read !== read) {
                last = { read, value: shape(read) };
            }

            return last.value;
        };
    },

    /** Shape the reads of two subscriptions into one value, at either one's change. */
    join<Left, Right, Value>(
        left: Subscription<Left>,
        right: Subscription<Right>,
        shape: (left: Left, right: Right) => Value,
    ): Subscription<Value> {
        // shape each pair of reads once, as the latest value and the watch read the same reads
        let last: { readonly left: Left; readonly right: Right; readonly value: Value } | undefined;
        const shaped = (read: Left, other: Right) => {
            if (last === undefined || last.left !== read || last.right !== other) {
                last = { left: read, right: other, value: shape(read, other) };
            }

            return last.value;
        };

        return {
            ready: Promise.all([left.ready, right.ready]).then(() => undefined),
            read: async () => shaped(await left.read(), await right.read()),
            latest: () => {
                // take both latest values, at the earlier position
                const read = left.latest();
                const other = right.latest();

                return read === undefined || other === undefined
                    ? undefined
                    : {
                          value: shaped(read.value, other.value),
                          position: db.LogPosition.earliest(read.position, other.position),
                          isComplete: read.isComplete && other.isComplete,
                      };
            },
            watch: (signal) => Subscription.joinWatch(left, right, shaped, signal),
            close: async () => {
                await Promise.all([left.close(), right.close()]);
            },
        };
    },

    /** Shape the latest reads of two live queries into one value at each change, until aborted. */
    async *joinWatch<Left, Right, Value>(
        left: Subscription<Left>,
        right: Subscription<Right>,
        shape: (left: Left, right: Right) => Value,
        signal: AbortSignal,
    ): AsyncGenerator<QuerySnapshot<Value>> {
        // shape again only once either read changed, at the earlier of both positions
        let last: { readonly left: Left; readonly right: Right; readonly value: Value } | undefined;
        for await (const latest of Subscription.latest({ left, right }, signal)) {
            const value =
                last !== undefined &&
                latest.left.value === last.left &&
                latest.right.value === last.right
                    ? last.value
                    : shape(latest.left.value, latest.right.value);
            last = { left: latest.left.value, right: latest.right.value, value };
            const position = db.LogPosition.earliest(latest.left.position, latest.right.position);
            const isComplete = latest.left.isComplete && latest.right.isComplete;
            yield { value, position, isComplete };
        }
    },

    /** Shape each watched read of a subscription into a value, again only once the read changed. */
    async *watched<Read, Value>(
        live: Subscription<Read>,
        shape: (read: Read) => Value,
        signal: AbortSignal,
    ): AsyncGenerator<QuerySnapshot<Value>> {
        let last: { readonly read: Read; readonly value: Value } | undefined;
        for await (const snapshot of live.watch(signal)) {
            const read = snapshot.value;
            const value = last !== undefined && read === last.read ? last.value : shape(read);
            last = { read, value };
            yield { ...snapshot, value };
        }
    },
};

/** Watch a subscription, and while its value is nothing another that opens. */
async function* watchEither<Value>(
    live: Subscription<Value>,
    isNothing: (value: Value) => boolean,
    open: () => Promise<Subscription<Value> | undefined>,
    signal: AbortSignal,
): AsyncGenerator<QuerySnapshot<Value>> {
    // read each stream on only once the reader does, the other until the first changes
    const stream = live.watch(signal);
    let first = stream.next();
    let stopping = new AbortController();
    let other: AsyncGenerator<QuerySnapshot<Value>> | undefined;
    let second: Promise<IteratorResult<QuerySnapshot<Value>>> | undefined;
    let lastSecond: Value | undefined;
    try {
        while (!signal.aborted) {
            const { isFirst, result } = await Promise.race([
                first.then((next) => ({ isFirst: true, result: next })),
                ...(second === undefined
                    ? []
                    : [second.then((next) => ({ isFirst: false, result: next }))]),
            ]);

            // end with the first
            if (isFirst && result.done === true) {
                return;
            }
            // yield the first's value, and watch the other while that is nothing
            else if (isFirst && result.done !== true) {
                stopping.abort();
                stopping = new AbortController();
                second = undefined;
                lastSecond = undefined;
                yield result.value;
                if (isNothing(result.value.value)) {
                    other = opened(open, AbortSignal.any([signal, stopping.signal]));
                    second = other.next();
                }
                first = stream.next();
            }
            // leave the other once it ends
            else if (result.done === true) {
                second = undefined;
            }
            // yield the other's value when it changed
            else {
                if (result.value.value !== lastSecond) {
                    lastSecond = result.value.value;
                    yield result.value;
                }
                second = other?.next();
            }
        }
        signal.throwIfAborted();
    } finally {
        // handle the pending reads, then stop the other
        first.catch(() => undefined);
        second?.catch(() => undefined);
        stopping.abort();
    }
}

/** Open a subscription and watch it, nothing where none opens before the signal aborts. */
async function* opened<Value>(
    open: () => Promise<Subscription<Value> | undefined>,
    signal: AbortSignal,
): AsyncGenerator<QuerySnapshot<Value>> {
    try {
        const live = await open();
        if (live !== undefined && !signal.aborted) {
            yield* live.watch(signal);
        }
    } catch (error) {
        // end once stopped
        if (error !== signal.reason) {
            throw error;
        }
    }
}
