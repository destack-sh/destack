import * as db from "@destack/db";
import type { Extras } from "@destack/db";
import { untilAborted } from "@destack/environment";
import { type Duration, mapValues, present, schema, type TimeScale } from "@destack/schema";
import * as sync from "@destack/sync";
import type { AggregateGroup } from "@destack/sync";
import type { ObjectType } from "../object/object.ts";
import type { ObjectGroup, ObjectView } from "../presentation/view.ts";
import type { ObjectQuery } from "../replica/replica.ts";
import { RelationName } from "../query/name.ts";
import type { AggregateOptions, FindOptions, FindResult } from "../query/item.ts";
import { type NestedItem, relateItems } from "../query/item.ts";
import type { LiveQuery, ObjectQueries } from "./access.ts";

/** How long a closed live query stays followed: for a while, always, or not at all when absent. */
export interface SubscribeOptions {
    /** How long the closed query stays followed, as Zero's time to live. */
    readonly ttl?: Duration | "forever";
}

/** A query's items a client follows live, with the query its open form compiled to. */
export interface LiveItems extends LiveQuery {
    /** The compiled query, whose includes decide how the items nest. */
    readonly query: sync.Query;
}

/** Follow queries in their open form live over a client's replica. */
export interface Subscriber {
    /** Follow a query's items live. */
    readonly rows: (
        object: ObjectType,
        query: Omit<ObjectQuery, "object" | "package">,
        options: SubscribeOptions,
    ) => LiveItems;
    /** Follow an aggregate query's groups live. */
    readonly results: (
        object: ObjectType,
        query: Omit<ObjectQuery, "object" | "package">,
        options: SubscribeOptions,
    ) => LiveQuery<readonly sync.AggregateGroup[]>;
}

/** The relational queries of one object type. */
export class ObjectQueryBuilder<Object extends ObjectType, Objects extends ObjectType> {
    /** Follow queries live over the client's replica. */
    readonly #subscriber: Subscriber;
    /** The queried object type. */
    readonly #object: Object;
    /** The view the queries read, absent to read every object. */
    readonly #viewing: Viewing | undefined;

    /** Query one object type through a client's subscriptions, narrowed by a view when given. */
    constructor(subscriber: Subscriber, object: Object, viewing?: Viewing) {
        this.#subscriber = subscriber;
        this.#object = object;
        this.#viewing = viewing;
    }

    /** Narrow the queries to what a view shows, its times at a moment, within a window. */
    viewed(
        view: ObjectView,
        moment: db.Moment,
        window?: TimeScale,
    ): ObjectQueryBuilder<Object, Objects> {
        return new ObjectQueryBuilder(this.#subscriber, this.#object, { view, moment, window });
    }

    /** Query each of some object types through one subscriber, by key. */
    static of<const Objects extends Readonly<Record<string, ObjectType>>>(
        subscriber: Subscriber,
        objects: Objects,
    ): ObjectQueries<Objects> {
        return mapValues<Objects, ObjectQueries<Objects>>(
            objects,
            (object) => new ObjectQueryBuilder(subscriber, object),
        );
    }

    /** Query the rows with their relations. */
    findMany<
        const Computed extends Extras = {},
        const Options extends FindOptions<Object, Objects, "many", Computed> = {},
    >(
        options?: Options & { readonly extras?: Computed },
    ): RelationalQuery<readonly FindResult<Object, Objects, Options>[]> {
        // select and nest each item as the options ask, narrowed by the builder's view
        const opened = this.#narrowed(options ?? {});
        const select = RelationalQuery.selecting(opened, (item) =>
            mapValues<NestedItem, FindResult<Object, Objects, Options>>(item, (value) => value),
        );

        return new RelationalQuery(this.#object, opened, (ttl) => {
            const live = this.#subscriber.rows(this.#object, opened, ttl);

            return RelationalQuery.presented(live, (items) =>
                items.map((item) => select(item, live.query)),
            );
        });
    }

    /** Query the first row with its relations. */
    findFirst<
        const Computed extends Extras = {},
        const Options extends Omit<FindOptions<Object, Objects, "many", Computed>, "limit"> = {},
    >(
        options?: Options & { readonly extras?: Computed },
    ): RelationalQuery<FindResult<Object, Objects, Options> | undefined> {
        // select and nest the first item as the options ask
        const opened: Omit<ObjectQuery, "object" | "package"> = options ?? {};
        const select = RelationalQuery.selecting(opened, (item) =>
            mapValues<NestedItem, FindResult<Object, Objects, Options>>(item, (value) => value),
        );
        const first = { ...opened, limit: 1 };

        return new RelationalQuery(this.#object, first, (ttl) => {
            const live = this.#subscriber.rows(this.#object, first, ttl);

            return RelationalQuery.presented(live, ([item]) =>
                item === undefined ? undefined : select(item, live.query),
            );
        });
    }

    /** Query the rows a view shows in its groups, live, every row in one without a field. */
    groups<
        const Computed extends Extras = {},
        const Options extends FindOptions<Object, Objects, "many", Computed> = {},
    >(
        options?: Options & { readonly extras?: Computed },
    ): RelationalQuery<readonly ObjectGroup<FindResult<Object, Objects, Options>>[]> {
        // read the view's rows, all in one group for a view grouping none
        const { view } = present(this.#viewing, "the view the groups are of");
        const object: ObjectType = this.#object;
        const rows = this.findMany(options);
        if (view.groupBy === undefined) {
            return new RelationalQuery(this.#object, rows.options, (subscribed) =>
                RelationalQuery.presented(rows.subscribe(subscribed), (items) => [
                    { value: null, rows: items },
                ]),
            );
        }

        // group by an attachment under every object it points to, the rows read with their attachments
        const attached = object.attachmentGrouping(view);
        if (attached !== undefined) {
            const pointed = new ObjectQueryBuilder(this.#subscriber, attached.target).findMany();

            return new RelationalQuery(this.#object, rows.options, (subscribed) =>
                RelationalQuery.joined(
                    rows.subscribe(subscribed),
                    pointed.subscribe(subscribed),
                    (items, objects) =>
                        object.groups(
                            view,
                            items,
                            objects.map((each) => schema.string().parse(each["id"])),
                        ),
                ),
            );
        }

        // read the values the view's field lists, else its referenced type
        const listed = object.groupValues(view);
        const target = object.grouping(view).field.target?.();

        // group by a reference in its objects' order, read live beside the rows
        if (listed === undefined && target !== undefined) {
            const referenced = new ObjectQueryBuilder(this.#subscriber, target).findMany();

            return new RelationalQuery(this.#object, rows.options, (subscribed) =>
                RelationalQuery.joined(
                    rows.subscribe(subscribed),
                    referenced.subscribe(subscribed),
                    (items, objects) =>
                        object.groups(
                            view,
                            items,
                            objects.map((each) => schema.string().parse(each["id"])),
                        ),
                ),
            );
        }

        // else group by the field's choices, or by the subjects in the order the rows give them
        return new RelationalQuery(this.#object, rows.options, (subscribed) =>
            RelationalQuery.presented(rows.subscribe(subscribed), (items) =>
                object.groups(view, items, listed),
            ),
        );
    }

    /** Narrow a query by the builder's view, leaving it as it is without one. */
    #narrowed(
        query: Omit<ObjectQuery, "object" | "package">,
    ): Omit<ObjectQuery, "object" | "package"> {
        const viewing = this.#viewing;

        return viewing === undefined
            ? query
            : this.#object.viewed(viewing.view, query, viewing.moment, viewing.window);
    }

    /** Measure the rows per group. */
    aggregate<const Options extends AggregateOptions<Object, Objects>>(
        options: Options,
    ): RelationalQuery<readonly AggregateGroup<Options>[]> {
        // measure the groups the options ask for
        const opened: AggregateOptions<ObjectType, ObjectType> = options;
        const { where, ...aggregate } = opened;
        const asked = { ...(where === undefined ? {} : { where }), aggregate };

        return new RelationalQuery(this.#object, asked, (ttl) =>
            RelationalQuery.presented(this.#subscriber.results(this.#object, asked, ttl), (rows) =>
                rows.map((row) =>
                    mapValues<sync.AggregateGroup, AggregateGroup<Options>>(row, (value) => value),
                ),
            ),
        );
    }
}

/** The value a query reads. */
export type QueryValue<Query> = Query extends Watched<infer Value> ? Value : never;

/** What yields a value at each change until aborted: a relational query, or a live one. */
export interface Watched<Value> {
    /** Yield the value at each change until the signal aborts. */
    readonly watch: (signal: AbortSignal) => AsyncIterable<Value>;
}

/** How a builder's queries are narrowed: the view they read, at a moment, within a window. */
interface Viewing {
    /** The view. */
    readonly view: ObjectView;
    /** The moment the view's times are bound at. */
    readonly moment: db.Moment;
    /** The window a calendar or timeline reads, absent for the rest. */
    readonly window: TimeScale | undefined;
}

/** A lazy query of a client's replica, read once when awaited and live when subscribed. */
export class RelationalQuery<Value> implements PromiseLike<Value> {
    /** The queried object type. */
    readonly object: ObjectType;
    /** The query in its open form. */
    readonly options: Omit<ObjectQuery, "object" | "package">;
    /** Follow the query live over the client's replica, its reads shaped into the query's value. */
    readonly #follow: (options: SubscribeOptions) => LiveQuery<Value>;

    /** Describe a query of one object type, followed live with its value shaped from its reads. */
    constructor(
        object: ObjectType,
        options: Omit<ObjectQuery, "object" | "package">,
        follow: (options: SubscribeOptions) => LiveQuery<Value>,
    ) {
        this.object = object;
        this.options = options;
        this.#follow = follow;
    }

    /** Select a query's items, reusing each unchanged item's object across reads. */
    static selecting<Result>(
        options: db.FindOptions,
        shape: (item: NestedItem) => Result,
    ): (item: sync.Item, query: sync.Query) => Result {
        const selected = new WeakMap<sync.Item, Result>();

        return (item, query) => {
            // reuse the selection of an unchanged item
            const known = selected.get(item);
            if (known !== undefined) {
                return known;
            }

            // select and shape a new item once
            const created = shape(RelationalQuery.select(item, options, query));
            selected.set(item, created);

            return created;
        };
    }

    /** Select the fields and nest each relation's selected items, as the query relates. */
    static select(item: sync.Item, options: db.FindOptions, query: sync.Query): NestedItem {
        // take the selected columns and every extra
        const columns = options.columns ?? {};
        const extras = options.extras ?? {};
        const isPicked = Object.values(columns).includes(true);
        const isSelected = (name: string) =>
            isPicked ? columns[name] === true : columns[name] !== false;
        const fields = Object.entries(item.row).filter(
            ([name]) => Object.hasOwn(extras, name) || isSelected(name),
        );

        // nest each relation's items, one item or null for a one relation
        const relations = db.FindOptions.includes(options).map(
            ([name, relation]): [string, NestedItem[string]] => {
                // take the type's relation holding the row, for a reference to several types
                const variants = RelationName.within(query, name);
                const nested =
                    variants.find((each) => (item.with[each] ?? []).length > 0) ??
                    present(variants[0], `a relation of include '${name}'`);
                const include = sync.included(query, nested);
                const selected = (item.with[nested] ?? []).map((entry) =>
                    RelationalQuery.select(entry, relation, include.query),
                );

                return [name, relateItems(include.relation, selected)];
            },
        );

        return Object.fromEntries([...fields, ...relations]);
    }

    /** Follow the query live over the client's replica until closed. */
    subscribe(options: SubscribeOptions = {}): LiveQuery<Value> {
        return this.#follow(options);
    }

    /** Read the query once, following it only until the replica has it. */
    then<Fulfilled = Value, Rejected = never>(
        fulfilled?: ((value: Value) => Fulfilled | PromiseLike<Fulfilled>) | null,
        rejected?: ((reason: unknown) => Rejected | PromiseLike<Rejected>) | null,
    ): PromiseLike<Fulfilled | Rejected> {
        return this.#read().then(fulfilled, rejected);
    }

    /** Follow the query until the replica has it, read it, and close it. */
    async #read(): Promise<Value> {
        const live = this.subscribe();
        try {
            await live.ready;

            return await live.read();
        } finally {
            await live.close();
        }
    }

    /** Read the query's value once the replica has it, then at every change until aborted. */
    async *watch(signal: AbortSignal): AsyncGenerator<Value> {
        const live = this.subscribe();
        try {
            // wait for the replica to have the query, unless aborted first
            await untilAborted(live.ready, signal);
            if (!signal.aborted) {
                yield* live.watch(signal);
            }
        } finally {
            await live.close();
        }
    }

    /** Read independent queries' latest values together at any one's change, until one ends. */
    static async *latest<const Queries extends Readonly<Record<string, Watched<unknown>>>>(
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
                await untilAborted(changed.promise, signal);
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
        } finally {
            stopped.abort();
            await watched;
        }
    }

    /** Follow a live query, and another that opens while a value of the first is nothing. */
    static either<Value>(
        live: LiveQuery<Value>,
        isNothing: (value: Value) => boolean,
        open: () => Promise<LiveQuery<Value> | undefined>,
    ): LiveQuery<Value> {
        // keep the others open to close with the first
        const closing = new AbortController();
        const others = new Set<LiveQuery<Value>>();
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
            watch: (signal) => RelationalQuery.#watchEither(live, isNothing, openOther, signal),
            close: async () => {
                closing.abort();
                await Promise.all([live, ...others].map((each) => each.close()));
            },
        };
    }

    /** Watch a live query, and while its value is nothing another that opens. */
    static async *#watchEither<Value>(
        live: LiveQuery<Value>,
        isNothing: (value: Value) => boolean,
        open: () => Promise<LiveQuery<Value> | undefined>,
        signal: AbortSignal,
    ): AsyncGenerator<Value> {
        // read each stream on only once the reader does, the other until the first changes
        const stream = live.watch(signal);
        let first = stream.next();
        let stopping = new AbortController();
        let other: AsyncGenerator<Value> | undefined;
        let second: Promise<IteratorResult<Value>> | undefined;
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
                    yield result.value;
                    if (isNothing(result.value)) {
                        other = RelationalQuery.#opened(
                            open,
                            AbortSignal.any([signal, stopping.signal]),
                        );
                        second = other.next();
                    }
                    first = stream.next();
                }
                // leave the other once it ends
                else if (result.done === true) {
                    second = undefined;
                }
                // yield the other's value
                else {
                    yield result.value;
                    second = other?.next();
                }
            }
        } finally {
            stopping.abort();
        }
    }

    /** Open a live query and watch it, nothing where none opens before the signal aborts. */
    static async *#opened<Value>(
        open: () => Promise<LiveQuery<Value> | undefined>,
        signal: AbortSignal,
    ): AsyncGenerator<Value> {
        try {
            const live = await open();
            if (live !== undefined && !signal.aborted) {
                yield* live.watch(signal);
            }
        } catch (error) {
            // rethrow unless stopped
            if (!signal.aborted) {
                throw error;
            }
        }
    }

    /** Shape each read of a live query into a value. */
    static presented<Read, Value>(
        live: LiveQuery<Read>,
        shape: (read: Read) => Value,
    ): LiveQuery<Value> {
        return {
            ready: live.ready,
            read: async () => shape(await live.read()),
            watch: (signal) => RelationalQuery.watched(live, shape, signal),
            close: () => live.close(),
        };
    }

    /** Shape the reads of two live queries into one value, at either one's change. */
    static joined<Left, Right, Value>(
        left: LiveQuery<Left>,
        right: LiveQuery<Right>,
        shape: (left: Left, right: Right) => Value,
    ): LiveQuery<Value> {
        return {
            ready: Promise.all([left.ready, right.ready]).then(() => undefined),
            read: async () => shape(await left.read(), await right.read()),
            watch: (signal) => RelationalQuery.joinedWatch(left, right, shape, signal),
            close: async () => {
                await Promise.all([left.close(), right.close()]);
            },
        };
    }

    /** Shape the latest reads of two live queries into one value at each change, until aborted. */
    static async *joinedWatch<Left, Right, Value>(
        left: LiveQuery<Left>,
        right: LiveQuery<Right>,
        shape: (left: Left, right: Right) => Value,
        signal: AbortSignal,
    ): AsyncGenerator<Value> {
        for await (const latest of RelationalQuery.latest({ left, right }, signal)) {
            yield shape(latest.left, latest.right);
        }
    }

    /** Shape each watched read of a live query into a value. */
    static async *watched<Read, Value>(
        live: LiveQuery<Read>,
        shape: (read: Read) => Value,
        signal: AbortSignal,
    ): AsyncGenerator<Value> {
        for await (const read of live.watch(signal)) {
            yield shape(read);
        }
    }
}
