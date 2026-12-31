import * as db from "@destack/db";
import { type Scheduler, abortable } from "@destack/environment";
import { canonicalize, JsonValue, mapValues, present } from "@destack/schema";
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

/** What a query of one type reads, and the fields its rows are grouped by. */
type QueryOptions = Omit<ObjectQueryInput, "object" | "package"> & {
    /** The fields its rows are grouped by, outermost first, absent for rows alone. */
    readonly groupBy?: readonly string[];
};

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
    readonly options: QueryOptions;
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
        options: QueryOptions,
        connection: Observable<ObjectConnectionState>,
        follow: () => Subscription<Read>,
        shape: ObjectQueryShape<Value, Read>,
        once: () => Promise<Read>,
    ) {
        // keep what the query reads, through which remote, and how it reads and shapes
        this.object = object;
        this.options = options;
        this.connection = connection;
        this.#shape = shape;
        this.#follow = follow;
        this.#once = once;
    }

    /** Describe a read of one type by how it follows live and reads once, by default once ready. */
    static of<Read>(
        object: ObjectType,
        options: QueryOptions,
        connection: Observable<ObjectConnectionState>,
        follow: () => Subscription<Read>,
        once: () => Promise<Read> = async () => await Subscription.read(follow()),
        isAbsent: (read: Read) => boolean = isMissing,
    ): ObjectQuery<Read, Read> {
        const shape = { of: (read: Read) => read, isAbsent };

        return new ObjectQuery(object, options, connection, follow, shape, once);
    }

    /** The query of the plain reads alone, which cross from a server render to its page. */
    get plain(): ObjectQuery<Read, Read> {
        const { object, options, connection } = this;

        return new ObjectQuery(
            object,
            options,
            connection,
            this.#follow,
            { of: (read) => read, isAbsent: (read) => this.isAbsent(read) },
            this.#once,
        );
    }

    /** Shape the query's value further, over the same plain reads. */
    map<Shaped>(shape: (value: Value) => Shaped): ObjectQuery<Shaped, Read> {
        const { object, options, connection } = this;
        const shaped = {
            of: (read: Read) => shape(this.shape(read)),
            isAbsent: (read: Read) => this.isAbsent(read),
        };

        return new ObjectQuery(object, options, connection, this.#follow, shaped, this.#once);
    }

    /** Report whether another query reads the same type, options and remote. */
    isSame(other: ObjectQuery<unknown>): boolean {
        return (
            this.object === other.object &&
            this.connection === other.connection &&
            keyOf(this.options) === keyOf(other.options)
        );
    }

    /** Shape a plain read of the query into its value. */
    shape(read: Read): Value {
        return this.#shape.of(read);
    }

    /** Report whether a plain read lacks what the query's home alone can tell. */
    isAbsent(read: Read): boolean {
        return this.#shape.isAbsent(read);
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
        compile: () => sync.Query,
        options: Omit<ObjectQueryInput, "object" | "package">,
        objects: () => readonly ObjectType[],
    ): Subscription<readonly FindResult[]> {
        const select = ObjectQuery.selecting(options, objects);

        return Subscription.map(items, (read) => read.map((item) => select(item, compile())));
    }

    /** Select a query's items, reusing each unchanged item's object across reads. */
    static selecting(
        options: db.FindOptions,
        objects: () => readonly ObjectType[],
    ): (item: sync.Item, query: sync.Query) => FindResult {
        const selected = new WeakMap<sync.Item, FindResult>();

        return (item, query) => {
            // reuse the selection of an unchanged item
            const known = selected.get(item);
            if (known !== undefined) {
                return known;
            }

            // select a new item once
            const created = ObjectQuery.select(item, options, query, objects());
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

        // join a text owner's chunks, which the caller may read, into its selected texts
        const owner = objects.find((object) => object.table === query.table);
        const chunks = Chunk.included(item.with[CHUNKS]?.map((entry) => entry.row));
        const texts =
            owner === undefined || owner.text.length === 0
                ? []
                : Object.entries(Chunk.text(owner, chunks, [])).filter(([name]) =>
                      isSelected(name),
                  );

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
    /** Report whether a plain read lacks what the query's home alone can tell. */
    isAbsent(read: Read): boolean;
}

/** Report whether a read has no object, no permission or a count of none, unlike a list. */
function isMissing(read: unknown): boolean {
    return read === undefined || read === null || read === false || read === 0;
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

/** What a subscription calls with each snapshot it takes, its failure or its end. */
export interface SubscriptionObserver<Value> {
    /** Take the query's next snapshot. */
    readonly next: (snapshot: QuerySnapshot<Value>) => void;
    /** Take the failure that ended the query. */
    readonly error: (error: unknown) => void;
    /** Take the query's end, as when its replica closed. */
    readonly complete: () => void;
}

/** A query a client follows on its replica until closed, predictions included. */
export interface Subscription<Value> {
    /** Settles once the query's value is complete, or once the query closes. */
    readonly ready: Promise<void>;
    /**
     * Read the value the replica has now, which may be incomplete.
     *
     * Wait for `ready` first where the value must be complete.
     */
    readonly read: () => Promise<Value>;
    /** Read the value the client has now, with its position, absent before its first value. */
    readonly latest: () => QuerySnapshot<Value> | undefined;
    /** Call an observer with the latest snapshot, then each one the client takes, until stopped. */
    readonly listen: (observer: SubscriptionObserver<Value>) => () => void;
    /** Stop following the query. */
    readonly close: () => Promise<void>;
}

/** A query's latest snapshot and the observers it calls with each next one. */
export class QuerySubject<Value> {
    /** The latest snapshot, absent before the first. */
    #latest: QuerySnapshot<Value> | undefined;
    /** How the query ended, absent while it follows. */
    #end: { readonly error: unknown } | "complete" | undefined;
    /** The observers to call. */
    readonly #observers = new Set<SubscriptionObserver<Value>>();

    /** The latest snapshot, absent before the first. */
    get latest(): QuerySnapshot<Value> | undefined {
        return this.#latest;
    }

    /** Call an observer with the latest snapshot, then each next one and the end, until stopped. */
    listen(observer: SubscriptionObserver<Value>): () => void {
        // end a late observer at once
        if (this.#end === "complete") {
            observer.complete();

            return () => undefined;
        }
        // fail a late observer at once
        else if (this.#end !== undefined) {
            observer.error(this.#end.error);

            return () => undefined;
        }
        // give the latest snapshot, then each next one
        else {
            this.#observers.add(observer);
            if (this.#latest !== undefined) {
                observer.next(this.#latest);
            }

            return () => void this.#observers.delete(observer);
        }
    }

    /** Take a snapshot as the latest, and call each observer with it. */
    next(snapshot: QuerySnapshot<Value>): void {
        this.#latest = snapshot;
        for (const observer of this.#observers) {
            observer.next(snapshot);
        }
    }

    /** End the query with a failure, calling each observer with it once. */
    error(error: unknown): void {
        if (this.#end === undefined) {
            this.#end = { error };
            const observers = [...this.#observers];
            this.#observers.clear();
            observers.forEach((observer) => observer.error(error));
        }
    }

    /** End the query, calling each observer once. */
    complete(): void {
        if (this.#end === undefined) {
            this.#end = "complete";
            const observers = [...this.#observers];
            this.#observers.clear();
            observers.forEach((observer) => observer.complete());
        }
    }
}

/** A subscription that reads lazily: each watch reads the query again from the start. */
export interface LazySubscription<Value> extends Omit<Subscription<Value>, "listen"> {
    /** Yield the query's value at each decision until aborted. */
    readonly watch: (signal: AbortSignal) => AsyncGenerator<QuerySnapshot<Value>>;
}

/** One opening of a subscription that opens again as a time comes. */
export interface SubscriptionOpening<Value> {
    /** The subscription. */
    readonly live: Subscription<Value>;
    /** The times it opens again at. */
    readonly times: readonly number[];
    /** The times it opens again at that change with the objects, absent while there is none. */
    readonly due: readonly Subscription<number | undefined>[];
}

/** The verbs of subscriptions: read once, count, shape and combine. */
export const Subscription = {
    /** Follow a lazy subscription, reading it while anyone listens. */
    from<Value>(lazy: LazySubscription<Value>): Subscription<Value> {
        // leave a failed readiness to its readers
        lazy.ready.catch(() => undefined);

        // read once the first observer listens, and stop once the last stops
        let subject = new QuerySubject<Value>();
        let listening = 0;
        let reading: AbortController | undefined;
        const read = async (target: QuerySubject<Value>, signal: AbortSignal) => {
            // take each value, ending with the watch unless stopped
            try {
                for await (const snapshot of lazy.watch(signal)) {
                    target.next(snapshot);
                }
                if (!signal.aborted) {
                    target.complete();
                }
            } catch (error: unknown) {
                // fail the observers unless stopped
                if (!signal.aborted) {
                    target.error(error);
                }
            }
        };

        return {
            ready: lazy.ready,
            read: lazy.read,
            latest: () => subject.latest ?? lazy.latest(),
            listen(observer) {
                // start reading at the first observer
                if (reading === undefined) {
                    reading = new AbortController();
                    read(subject, reading.signal).catch(reportError);
                }

                // listen
                const stop = subject.listen(observer);
                listening++;

                // stop reading once the last observer stops
                let isStopped = false;

                return () => {
                    if (!isStopped) {
                        isStopped = true;
                        stop();
                        listening--;

                        // stop reading after the last, forgetting values the source may change
                        if (listening === 0) {
                            reading?.abort();
                            reading = undefined;
                            subject = new QuerySubject<Value>();
                        }
                    }
                };
            },
            close: async () => {
                reading?.abort();
                await lazy.close();
            },
        };
    },

    /** Count a subscription as the world's work until its first value or its close. */
    counted<Value>(live: Subscription<Value>, scheduler: Scheduler): Subscription<Value> {
        const first = Promise.withResolvers<void>();
        scheduler.task(async () => first.promise).catch(reportError);

        return {
            ready: live.ready,
            read: live.read,
            latest: live.latest,
            listen: (observer) =>
                // stop counting at the first value, or once it ends without one
                live.listen({
                    next: (snapshot) => {
                        first.resolve();
                        observer.next(snapshot);
                    },
                    error: (error) => {
                        first.resolve();
                        observer.error(error);
                    },
                    complete: () => {
                        first.resolve();
                        observer.complete();
                    },
                }),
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

    /** Yield a subscription's latest snapshot, then the latest at each change, until aborted. */
    async *watch<Value>(
        live: Subscription<Value>,
        signal: AbortSignal,
    ): AsyncGenerator<QuerySnapshot<Value>> {
        // keep the latest snapshot the reader has not taken, and how the query ended
        let pending: QuerySnapshot<Value> | undefined;
        let end: { readonly error: unknown } | "complete" | undefined;
        let woken = Promise.withResolvers<void>();
        const stop = live.listen({
            next: (snapshot) => {
                pending = snapshot;
                woken.resolve();
            },
            error: (error) => {
                end ??= { error };
                woken.resolve();
            },
            complete: () => {
                end ??= "complete";
                woken.resolve();
            },
        });

        // yield each latest snapshot until the query ends or the signal aborts
        try {
            while (!signal.aborted) {
                // yield the latest snapshot
                if (pending !== undefined) {
                    const snapshot = pending;
                    pending = undefined;
                    yield snapshot;
                }
                // end with the query
                else if (end === "complete") {
                    return;
                }
                // fail with the query
                else if (end !== undefined) {
                    throw end.error;
                }
                // wait for the next
                else {
                    await abortable(woken.promise, signal);
                    woken = Promise.withResolvers<void>();
                }
            }
            signal.throwIfAborted();
        } finally {
            stop();
        }
    },

    /** Yield a subscription's value at each change, without its positions, until aborted. */
    async *values<Value>(live: Subscription<Value>, signal: AbortSignal): AsyncGenerator<Value> {
        let last: { readonly value: Value } | undefined;
        for await (const { value } of Subscription.watch(live, signal)) {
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
        const subject = new QuerySubject<Value>();
        const read = value.then((settled) => {
            const snapshot = { value: settled, position, isComplete: true };
            subject.next(snapshot);

            return snapshot;
        });
        const ready = read.then(() => undefined);
        read.catch((error: unknown) => subject.error(error));
        ready.catch(() => undefined);

        return {
            ready,
            read: async () => (await read).value,
            latest: () => subject.latest,
            listen: (observer) => subject.listen(observer),
            close: async () => undefined,
        };
    },

    /** Follow a subscription that opens later, once its opening resolves. */
    defer<Value>(open: () => Promise<Subscription<Value>>): Subscription<Value> {
        // open it once, leaving its failure to its readers
        let current: Subscription<Value> | undefined;
        const opening = open().then((live) => (current = live));
        opening.catch(() => undefined);
        const ready = opening.then(async (live) => await live.ready);
        ready.catch(() => undefined);

        return {
            ready,
            read: async () => await (await opening).read(),
            latest: () => current?.latest(),
            listen(observer) {
                // listen once open, unless stopped before
                let stop: (() => void) | undefined;
                let isStopped = false;
                opening.then(
                    (live) => {
                        if (!isStopped) {
                            stop = live.listen(observer);
                        }
                    },
                    (error: unknown) => {
                        if (!isStopped) {
                            observer.error(error);
                        }
                    },
                );

                return () => {
                    isStopped = true;
                    stop?.();
                };
            },
            close: async () => {
                // close what opened
                const opened = await opening.catch(() => undefined);
                await opened?.close();
            },
        };
    },

    /** Follow a subscription, and another that opens while a value of the first is nothing. */
    either<Value>(
        live: Subscription<Value>,
        isNothing: (value: Value) => boolean,
        open: () => Promise<Subscription<Value> | undefined>,
    ): Subscription<Value> {
        // keep the others open to close with the first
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
            listen(observer) {
                // follow the other only for the first's latest value
                let generation = 0;
                let isStopped = false;
                let stopOther: (() => void) | undefined;
                let lastOther: { readonly value: Value } | undefined;

                // leave the other, or give its changed values
                const leave = () => {
                    // stop following it, dropping one still opening
                    generation++;
                    stopOther?.();
                    stopOther = undefined;
                    lastOther = undefined;
                };
                const follow = (snapshot: QuerySnapshot<Value>) => {
                    // give the other's value when it changed
                    if (lastOther === undefined || snapshot.value !== lastOther.value) {
                        lastOther = { value: snapshot.value };
                        observer.next(snapshot);
                    }
                };

                // give the first's values, opening the other while one is nothing
                const stopFirst = live.listen({
                    next: (snapshot) => {
                        leave();
                        observer.next(snapshot);
                        if (isNothing(snapshot.value)) {
                            const opened = generation;
                            openOther().then((other) => {
                                if (other !== undefined && !isStopped && opened === generation) {
                                    stopOther = other.listen({
                                        next: follow,
                                        error: observer.error,
                                        complete: () => undefined,
                                    });
                                }
                            }, observer.error);
                        }
                    },
                    error: observer.error,
                    complete: observer.complete,
                });

                return () => {
                    isStopped = true;
                    leave();
                    stopFirst();
                };
            },
            close: async () => {
                await Promise.all([live, ...others].map((each) => each.close()));
            },
        };
    },

    /** Follow a subscription, opened again as the earliest of its times comes. */
    renew<Value>(
        open: () => SubscriptionOpening<Value>,
        wait: (time: number, signal: AbortSignal) => Promise<void>,
    ): Subscription<Value> {
        // follow one opening at a time, the one before staying open until the next is ready
        const closing = new AbortController();
        const listeners = new Set<{
            readonly observer: SubscriptionObserver<Value>;
            stop: () => void;
        }>();
        let earlier: Subscription<Value> | undefined;
        let current = open();

        // tell every listener a failure
        const fail = (error: unknown) => {
            listeners.forEach(({ observer }) => observer.error(error));
        };

        // wait for the earliest time of an opening, again at each change of it
        const follow = ({ times, due }: SubscriptionOpening<Value>) => {
            // remember the time each reads, and the wait for the earliest
            let waiting = new AbortController();
            const latest = new Map<Subscription<number | undefined>, number | undefined>();
            const waitEarliest = () => {
                // stop waiting for an earlier read's time
                waiting.abort();
                waiting = new AbortController();
                const signal = AbortSignal.any([waiting.signal, closing.signal]);

                // open again once the earliest time comes
                const known = [...times, ...latest.values()].filter((time) => time !== undefined);
                if (known.length > 0) {
                    wait(Math.min(...known), signal).then(
                        () => {
                            if (!signal.aborted) {
                                stop();
                                renew();
                            }
                        },
                        (error: unknown) => {
                            if (!signal.aborted) {
                                fail(error);
                            }
                        },
                    );
                }
            };

            // follow each time that changes with the objects
            const stops = due.map((each) =>
                each.listen({
                    next: ({ value }) => {
                        if (!latest.has(each) || latest.get(each) !== value) {
                            latest.set(each, value);
                            waitEarliest();
                        }
                    },
                    error: fail,
                    complete: () => undefined,
                }),
            );

            // stop waiting and following
            const stop = () => {
                waiting.abort();
                stops.forEach((each) => each());
                due.forEach((each) => void each.close().catch(reportError));
            };
            waitEarliest();

            return stop;
        };

        // open again, moving each listener, and close the opening before once this one is ready
        const renew = () => {
            // open again at the present time
            void earlier?.close().catch(reportError);
            const last = current.live;
            earlier = last;
            current = open();
            stopWaiting = follow(current);

            // move each listener
            listeners.forEach((listener) => {
                const { stop } = listener;
                listener.stop = current.live.listen(listener.observer);
                stop();
            });

            // close the opening before
            const close = async () => {
                if (earlier === last) {
                    earlier = undefined;
                    await last.close();
                }
            };
            current.live.ready.then(close, () => undefined).catch(reportError);
        };
        let stopWaiting = follow(current);

        return {
            get ready() {
                return current.live.ready;
            },
            read: () => current.live.read(),
            latest: () => current.live.latest() ?? earlier?.latest(),
            listen(observer) {
                const listener = { observer, stop: current.live.listen(observer) };
                listeners.add(listener);

                return () => {
                    listeners.delete(listener);
                    listener.stop();
                };
            },
            close: async () => {
                // stop waiting, then close what is open
                closing.abort();
                stopWaiting();
                await Promise.all([current.live.close(), earlier?.close()]);
            },
        };
    },

    /** Follow a subscription, its values incomplete, until another opens in its place. */
    replace<Value>(
        first: Subscription<Value>,
        open: () => Promise<Subscription<Value>>,
    ): Subscription<Value> {
        // give the first's values as incomplete
        const partial = (snapshot: QuerySnapshot<Value>) => ({ ...snapshot, isComplete: false });
        let second: Subscription<Value> | undefined;
        let isClosed = false;

        // close the first once the other opens, or the other when closed before
        const opening = open().then(async (live) => {
            if (isClosed) {
                await live.close();
            } else {
                second = live;
                await first.close();
            }

            return live;
        });
        const ready = opening.then(async (live) => await live.ready);
        ready.catch(() => undefined);

        return {
            ready,
            read: async () => await (second ?? first).read(),
            latest: () => {
                // read the first's value until the other opens
                const latest = first.latest();

                return second === undefined
                    ? latest === undefined
                        ? undefined
                        : partial(latest)
                    : second.latest();
            },
            listen(observer) {
                // follow the other at once when open
                if (second !== undefined) {
                    return second.listen(observer);
                }

                // follow the first until the other opens
                let isStopped = false;
                let stop = first.listen({
                    next: (snapshot) => observer.next(partial(snapshot)),
                    error: observer.error,
                    complete: () => {
                        // end with the first unless the other opened
                        if (second === undefined) {
                            observer.complete();
                        }
                    },
                });
                opening.then(
                    (live) => {
                        if (!isStopped && !isClosed) {
                            stop();
                            stop = live.listen(observer);
                        }
                    },
                    (error: unknown) => {
                        if (!isStopped && !isClosed) {
                            observer.error(error);
                        }
                    },
                );

                return () => {
                    isStopped = true;
                    stop();
                };
            },
            close: async () => {
                isClosed = true;
                await (second ?? first).close();
            },
        };
    },

    /** Hold back a subscription's incomplete reads that miss something, until one has it. */
    whole<Value>(
        live: Subscription<Value>,
        isWhole: (read: Value) => boolean,
    ): Subscription<Value> {
        // take a complete read, or one missing nothing
        const isReady = (snapshot: QuerySnapshot<Value>) =>
            snapshot.isComplete || isWhole(snapshot.value);

        return {
            ready: live.ready,
            read: live.read,
            latest: () => {
                const latest = live.latest();

                return latest !== undefined && isReady(latest) ? latest : undefined;
            },
            listen: (observer) =>
                live.listen({
                    next: (snapshot) => {
                        if (isReady(snapshot)) {
                            observer.next(snapshot);
                        }
                    },
                    error: observer.error,
                    complete: observer.complete,
                }),
            close: () => live.close(),
        };
    },

    /** Give each value of a subscription once what it needs is prepared, the latest value alone. */
    prepare<Value>(
        live: Subscription<Value>,
        prepare: (value: Value) => Promise<void> | undefined,
    ): Subscription<Value> {
        // read a value once prepared
        let latest: QuerySnapshot<Value> | undefined;
        const read = async () => {
            const value = await live.read();
            await prepare(value);

            return value;
        };

        return {
            get ready() {
                return live.ready.then(async () => void (await read()));
            },
            read,
            latest: () => latest,
            listen: (observer) => {
                // give a prepared value unless a later one came or the observer stopped
                let last: QuerySnapshot<Value> | undefined;
                const give = (snapshot: QuerySnapshot<Value>) => {
                    if (snapshot === last) {
                        latest = snapshot;
                        observer.next(snapshot);
                    }
                };
                const stop = live.listen({
                    next: (snapshot) => {
                        last = snapshot;
                        const preparing = prepare(snapshot.value);
                        if (preparing === undefined) {
                            give(snapshot);
                        } else {
                            preparing.then(
                                () => give(snapshot),
                                (error: unknown) => observer.error(error),
                            );
                        }
                    },
                    error: observer.error,
                    complete: observer.complete,
                });

                return () => {
                    last = undefined;
                    stop();
                };
            },
            close: () => live.close(),
        };
    },

    /** Shape each read of a subscription into a value. */
    map<Read, Value>(live: Subscription<Read>, shape: (read: Read) => Value): Subscription<Value> {
        // shape each read once, as the latest value and the observers read the same reads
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
            listen: (observer) =>
                live.listen({
                    next: (snapshot) =>
                        observer.next({ ...snapshot, value: shaped(snapshot.value) }),
                    error: observer.error,
                    complete: observer.complete,
                }),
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
        // shape each pair of reads once, as the latest value and the observers read the same reads
        let last: { readonly left: Left; readonly right: Right; readonly value: Value } | undefined;
        const shaped = (read: Left, other: Right) => {
            if (last === undefined || last.left !== read || last.right !== other) {
                last = { left: read, right: other, value: shape(read, other) };
            }

            return last.value;
        };
        const joined = (
            read: QuerySnapshot<Left> | undefined,
            other: QuerySnapshot<Right> | undefined,
        ): QuerySnapshot<Value> | undefined =>
            read === undefined || other === undefined
                ? undefined
                : {
                      value: shaped(read.value, other.value),
                      position: db.LogPosition.earliest(read.position, other.position),
                      isComplete: read.isComplete && other.isComplete,
                  };

        // leave a failed readiness to its readers
        const ready = Promise.all([left.ready, right.ready]).then(() => undefined);
        ready.catch(() => undefined);

        return {
            ready,
            read: async () => shaped(await left.read(), await right.read()),
            latest: () => joined(left.latest(), right.latest()),
            listen(observer) {
                // give the joined snapshot once both sides have one, at either one's change
                let read: QuerySnapshot<Left> | undefined;
                let other: QuerySnapshot<Right> | undefined;
                let stopRight: (() => void) | undefined;
                let isEnded = false;
                const give = () => {
                    const snapshot = joined(read, other);
                    if (snapshot !== undefined && !isEnded) {
                        observer.next(snapshot);
                    }
                };
                const end = (ending: () => void) => {
                    if (!isEnded) {
                        isEnded = true;
                        ending();
                    }
                };

                // end with either side
                const stopLeft = left.listen({
                    next: (snapshot) => {
                        read = snapshot;
                        give();
                    },
                    error: (error) => end(() => observer.error(error)),
                    complete: () => end(observer.complete),
                });
                stopRight = right.listen({
                    next: (snapshot) => {
                        other = snapshot;
                        give();
                    },
                    error: (error) => end(() => observer.error(error)),
                    complete: () => end(observer.complete),
                });

                return () => {
                    isEnded = true;
                    stopLeft();
                    stopRight?.();
                };
            },
            close: async () => {
                await Promise.all([left.close(), right.close()]);
            },
        };
    },
};

/** Write options as text, in which only an order depends on the order of its fields. */
function keyOf(options: QueryOptions): string {
    // write each order as a list of its fields
    const text = JSON.stringify(options, (name, value: unknown) =>
        name === "orderBy" && typeof value === "object" ? Object.entries({ ...value }) : value,
    );

    return canonicalize(JsonValue.parse(text));
}
