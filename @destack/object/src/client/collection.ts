import { ActionContext } from "../declare/template.ts";
import {
    type BucketStart,
    Composite,
    Condition,
    Expression,
    type Extras,
    type LogPosition,
    type Moment,
    Namespace,
    Order,
    Predicate,
    Row,
    TABLE,
    Table,
} from "@destack/db";
import { type Clock, type Environment, waitUntil } from "@destack/environment";
import {
    type JsonObject,
    JsonValue,
    mapValues,
    present,
    schema,
    type TimeScale,
} from "@destack/schema";
import type * as sync from "@destack/sync";
import { type AggregateGroup, ObjectReference } from "@destack/sync";
import { CallError } from "../error/call.ts";
import { ObjectError } from "../error/error.ts";
import { COLLECTION_READS, type CollectionRead, Method } from "../method/method.ts";
import type { CallInput, MethodOutput, MutationName, QueryName } from "../method/procedure.ts";
import type { Field } from "../field/field.ts";
import type { ObjectType } from "../object/object.ts";
import { EVERY_SCOPE } from "../method/kind.ts";
import { MAX_PAGE_LIMIT } from "../method/page.ts";
import { ObjectGroup, type ObjectGroupListing, Layout } from "../presentation/layout.ts";
import { ObjectFacet } from "../presentation/facet.ts";
import { ObjectTotals } from "../presentation/totals.ts";
import type {
    AggregateOptions,
    ConditionOf,
    FindInput,
    FindOptions,
    FindResult,
} from "../query/item.ts";
import type { ObjectQueryInput, PermissionDecision, PermissionTarget } from "../replica/replica.ts";
import type { Submission } from "./submission.ts";
import type { ProcedureRouter } from "../procedure/index.ts";
import { ObjectLink, ObjectTransport } from "./link.ts";
import type { ClientOptions, ClientTarget, ObjectsOf } from "./package.ts";
import { Subscription, ObjectQuery } from "./query.ts";
import { QueryPhase } from "../query/query.ts";
import { QueryTime } from "@destack/sync";
import type { Observable } from "./observable.ts";
import type { ObjectConnection } from "../replica/connection.ts";
import type { ObjectConnectionState } from "../replica/remote.ts";
import type { Upload, UploadInput, UploadSource } from "../file/client.ts";

/** The name of the bucket among the group columns of a measure, which no field has. */
const BUCKET = "$bucket";

/** One page of a list read at a log position, and the cursor to the next. */
const LIST_PAGE = schema.looseObject({
    items: schema.array(schema.record(schema.string(), schema.json())),
    cursor: schema.string().nullable(),
});

/** One group of an aggregate's objects: its fields' values as rows store them, and its measures. */
export type ObjectAggregateGroup<Options extends sync.Aggregate = sync.Aggregate> = {
    /** The values of the group fields, a reference whole. */
    readonly group: { readonly [Name in keyof AggregateGroup<Options>["group"]]: JsonValue };
    /** The measures, by name. */
    readonly values: AggregateGroup<Options>["values"];
};

/** The objects of a layout that a read sorts into buckets, by a number, a time or a date. */
export type BucketOptions<
    Start extends BucketStart,
    Object extends ObjectType,
    Objects extends ObjectType,
> = ReadOptions & {
    /** The field that places an object in a bucket. */
    readonly name: string;
    /** The starts of the buckets, ascending. */
    readonly starts: readonly Start[];
    /** The filter of the objects. */
    readonly where?: ConditionOf<Object, Objects>;
    /** The layout of the objects. */
    readonly layout: Layout;
};

/** What a read takes beside its query: the scope it reads, and the layout it shows. */
export interface ReadOptions {
    /** The scope the read reads, `-` for every scope. */
    readonly scope?: string;
    /** The layout whose filter, order and nesting the read takes on. */
    readonly layout?: Layout;
    /** The window a calendar or timeline layout reads. */
    readonly window?: TimeScale;
    /** The lifecycle phase whose objects alone the read selects, such as the trash. */
    readonly phase?: QueryPhase;
}

/** A query a source reads of one object type. */
type SourceQuery = Omit<ObjectQueryInput, "object" | "package">;

/** Where a collection's reads and calls go: a replica followed live, a server's layout, or HTTP. */
export interface ObjectSource {
    /** The clock its live reads follow, absent where each read shows one moment. */
    readonly clock: Pick<Clock, "now" | "sleep"> | undefined;
    /** Whether the remote that makes the source's queries whole answers now. */
    readonly connection: Observable<ObjectConnectionState>;
    /** Follow a query's objects live, each selected and nested as the query asks. */
    readonly rows: (
        object: ObjectType,
        query: Omit<ObjectQueryInput, "object" | "package">,
    ) => Subscription<readonly FindResult[]>;
    /** Follow an aggregate query's groups live. */
    readonly results: (
        object: ObjectType,
        query: Omit<ObjectQueryInput, "object" | "package">,
    ) => Subscription<readonly sync.AggregateGroup[]>;
    /** Find a query's items once, each nested and selected as the query asks. */
    readonly find: (
        object: ObjectType,
        query: Omit<ObjectQueryInput, "object" | "package">,
    ) => Promise<readonly FindResult[]>;
    /** Get the objects a query addresses by reference, resolving identifiers and keys. */
    readonly get: (
        object: ObjectType,
        query: Omit<ObjectQueryInput, "object" | "package">,
        references: readonly { readonly scope?: string; readonly id: string }[],
    ) => Promise<readonly FindResult[]>;
    /** Measure an aggregate query's groups once. */
    readonly measure: (
        object: ObjectType,
        query: Omit<ObjectQueryInput, "object" | "package">,
    ) => Promise<readonly sync.AggregateGroup[]>;
    /** Call a method that changes objects, predicted where a replica holds them. */
    readonly call: (object: ObjectType, name: string, input: JsonObject) => Submission<unknown>;
    /** Call a method that reads or streams at the object's home. */
    readonly ask: (
        object: ObjectType,
        name: string,
        input: JsonObject,
        options?: { readonly signal?: AbortSignal },
    ) => Promise<unknown>;
    /** Start sending a file to the store keeping an object type's objects. */
    readonly upload: (object: ObjectType, body: UploadSource, input: UploadInput) => Upload;
    /** Follow what the caller may do on an object, or on a new one in the scope. */
    readonly permissions: (
        object: ObjectType,
        target: PermissionTarget,
    ) => Subscription<PermissionDecision>;
}

/** The verbs of object sources. */
export const ObjectSource = {
    /** Refuse every method call and upload, for a source that only reads, as a method's does. */
    readOnly(where: string): Pick<ObjectSource, "call" | "ask" | "upload"> {
        const refuse = (object: ObjectType, name: string): never => {
            throw ObjectError.of(
                "METHOD_INVALID",
                `call of '${object.name}.${name}' is invalid: read-only in '${where}'`,
            );
        };

        return { call: refuse, ask: refuse, upload: ObjectSource.refuseUpload(where) };
    },

    /** Read through a source's home as the log stood at a position, refusing every call. */
    at(source: ObjectSource, at: LogPosition): ObjectSource {
        // read every page of the home's list at the position
        const find: ObjectSource["find"] = async (object, query) => {
            // name a scope as the list's input does, else read the home's own
            const { scope = EVERY_SCOPE, limit = Infinity, ...options } = query;
            const scoped = scope === EVERY_SCOPE ? {} : object.in(scope);

            // read pages until the last one or the limit
            const rows: FindResult[] = [];
            let cursor: string | null = null;
            do {
                const size = Math.min(MAX_PAGE_LIMIT, limit - rows.length);
                const after = cursor === null ? {} : { cursor };
                const input = JsonValue.object(
                    JsonValue.of({ ...options, ...scoped, limit: size, ...after, at }),
                );
                const page = LIST_PAGE.parse(await source.ask(object, "list", input));

                // decode each row's columns, its relations and rollups read as the list answers them
                rows.push(
                    ...page.items.map((item) => ({
                        ...item,
                        ...Table.receive(object.table, item),
                    })),
                );
                cursor = page.cursor;
            } while (cursor !== null && rows.length < limit);

            return rows;
        };

        return {
            clock: undefined,
            connection: source.connection,
            rows: (object, query) => Subscription.once(find(object, query), at),
            results: (object) => ObjectSource.refuseAggregate(object),
            find,
            get: async (object, query) => await find(object, query),
            measure: (object) => ObjectSource.refuseAggregate(object),
            permissions: source.permissions,
            ...ObjectSource.readOnly("a past version"),
        };
    },

    /** Read a source's queries at the present moment, its live ones again as their times come. */
    live(source: ObjectSource, moment: () => Moment): ObjectSource {
        // bind the times a query has, reading the moment only for one with times
        const once = (query: SourceQuery) =>
            QueryTime.read(query.where ?? {}).length === 0
                ? query
                : QueryTime.bind(query, moment());

        // follow a query, again at each time its condition changes
        const follow = <Value>(
            object: ObjectType,
            query: SourceQuery,
            read: (query: SourceQuery) => Subscription<Value>,
        ): Subscription<Value> => {
            // read a query without times, or of a source of one moment, once
            const { clock } = source;
            const times = QueryTime.read(query.where ?? {});
            if (clock === undefined || times.length === 0) {
                return read(once(query));
            }

            // check live Now comparisons
            const started = moment();
            requireLiveQueryTimes(object, query, started);
            const calendar = times.filter((time) => time.next(started) !== undefined);
            if (calendar.length === 0) {
                return read(query);
            }

            // bind calendar times for today
            const open = () => {
                const current = moment();

                return {
                    live: read(QueryTime.bind(query, current, "calendar")),
                    times: calendar.flatMap((time) => time.next(current) ?? []),
                };
            };

            return Subscription.renew(open, (time, signal) => waitUntil(clock, time, signal));
        };

        return {
            clock: source.clock,
            connection: source.connection,
            rows: (object, query) => follow(object, query, (each) => source.rows(object, each)),
            results: (object, query) =>
                follow(object, query, (each) => source.results(object, each)),
            find: (object, query) => source.find(object, once(query)),
            get: (object, query, references) => source.get(object, once(query), references),
            measure: (object, query) => source.measure(object, once(query)),
            call: (object, name, input) => source.call(object, name, input),
            ask: (object, name, input, options) => source.ask(object, name, input, options),
            upload: (object, body, input) => source.upload(object, body, input),
            permissions: (object, target) => source.permissions(object, target),
        };
    },

    /** Refuse an aggregate, which the home's list does not read at a log position. */
    refuseAggregate(object: ObjectType): never {
        throw ObjectError.of(
            "METHOD_INVALID",
            `aggregate of '${object.name}' is invalid: no aggregates at a log position`,
        );
    },

    /** Refuse every upload, for a source no store's files reach, such as a replica's. */
    refuseUpload(where: string): ObjectSource["upload"] {
        return (object) => {
            throw ObjectError.of(
                "FILE_INVALID",
                `upload of '${object.name}' is invalid: no files in '${where}'`,
            );
        };
    },
};

/** The methods of an object type as a collection's verbs: writes submitted, reads requested. */
export type ObjectMethods<Object extends ObjectType> = {
    readonly [Name in MutationName<Object>]: (
        input: CallInput<Object, Name>,
    ) => Submission<MethodOutput<Object, Name>>;
} & {
    readonly [Name in Exclude<QueryName<Object>, CollectionRead>]: (
        input: CallInput<Object, Name>,
        options?: { readonly signal?: AbortSignal },
    ) => Promise<MethodOutput<Object, Name>>;
};

/** One object type's objects: found, counted and grouped once or live, changed by its methods. */
export type ObjectCollection<
    Object extends ObjectType,
    Objects extends ObjectType = Object,
> = Collection<Object, Objects> & ObjectMethods<Object>;

/** A client of some object types: each one's collection by its key. */
export type ObjectClient<Objects extends Readonly<Record<string, ObjectType>>> = {
    readonly [Key in keyof Objects]: ObjectCollection<Objects[Key], Objects[keyof Objects]>;
};

/** One object type's objects, its reads here and its methods defined as verbs on construction. */
class Collection<Object extends ObjectType, Objects extends ObjectType> {
    /** The object type. */
    readonly object: Object;
    /** Where the reads and calls go. */
    readonly #source: ObjectSource;
    /** Read where layouts bind their conditions: the person and the time. */
    readonly #context: () => ActionContext;

    /** Read one object type through a source, and call each method a client may call. */
    private constructor(source: ObjectSource, object: Object, context: () => ActionContext) {
        // read through the source, binding layouts where they run
        this.#source = ObjectSource.live(source, () => context().moment);
        this.object = object;
        this.#context = context;

        // define each routed method other than the reads: a write submitted, a read asked
        const callable = Object.entries(object.methods).filter(
            ([name, method]) =>
                Method.isRouted(method) && !COLLECTION_READS.some((read) => read === name),
        );
        for (const [name, method] of callable) {
            const verb = method.mutates
                ? (input: JsonObject) => source.call(object, name, input)
                : (input: JsonObject, options?: { readonly signal?: AbortSignal }) =>
                      source.ask(object, name, input, options);
            Object.defineProperty(this, name, { value: verb, enumerable: true });
        }

        // bind the reads, so each verb works taken off the collection as the methods do
        const reads = Object.getOwnPropertyNames(Collection.prototype).filter(
            (name) => name !== "constructor",
        );
        for (const name of reads) {
            const read: unknown = Reflect.get(this, name);
            if (typeof read === "function") {
                Object.defineProperty(this, name, { value: read.bind(this), enumerable: true });
            }
        }
    }

    /** Read and call one object type, its methods as verbs. */
    static of<Object extends ObjectType, Objects extends ObjectType = Object>(
        source: ObjectSource,
        object: Object,
        context: () => ActionContext,
    ): ObjectCollection<Object, Objects> {
        // read the collection with the methods its constructor defined
        const collection = new Collection<Object, Objects>(source, object, context);

        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- the constructor defines each method
        return collection as ObjectCollection<Object, Objects>;
    }

    /** Read and call each of some object types, its methods as verbs, by key. */
    static each<const Objects extends Readonly<Record<string, ObjectType>>>(
        source: ObjectSource,
        objects: Objects,
        context: () => ActionContext,
    ): ObjectClient<Objects> {
        return mapValues<Objects, ObjectClient<Objects>>(objects, (object) =>
            Collection.of(source, object, context),
        );
    }

    /** Find the objects meeting the options, each with its relations. */
    findMany<
        const Computed extends Extras = {},
        const Options extends FindOptions<Object, Objects, "many", Computed> & ReadOptions = {},
    >(
        options?: FindInput<Object, Objects, Options, Computed, ReadOptions> & ReadOptions,
    ): ObjectQuery<readonly FindResult<Object, Objects, Options>[]> {
        return this.#find<Options>(this.#narrowed(options ?? {}));
    }

    /** Find the objects a query selects, in the arrangement a list shows. */
    #find<Options>(
        opened: Omit<ObjectQueryInput, "object" | "package">,
        arrange: (items: readonly FindResult[]) => readonly FindResult[] = (items) => items,
    ): ObjectQuery<readonly FindResult<Object, Objects, Options>[]> {
        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- the source selects each row as the options ask
        const typed = (row: FindResult) => row as FindResult<Object, Objects, Options>;

        return ObjectQuery.of(
            this.object,
            opened,
            this.#source.connection,
            () =>
                Subscription.map(this.#source.rows(this.object, opened), (items) =>
                    arrange(items).map(typed),
                ),
            async () => arrange(await this.#source.find(this.object, opened)).map(typed),
        );
    }

    /** Follow whether the caller has a permission on an object, as its access rows change. */
    check(input: {
        /** The object. */
        readonly object: ObjectReference;
        /** The permission of the object's type. */
        readonly permission: string;
    }): ObjectQuery<boolean, boolean> {
        const { object, permission } = input;
        const options = { where: { object }, permission };

        return ObjectQuery.of(this.object, options, this.#source.connection, () =>
            Subscription.map(this.#source.permissions(this.object, object), ({ permissions }) =>
                permissions.includes(permission),
            ),
        );
    }

    /** Find the first object meeting the options, with its relations. */
    findFirst<
        const Computed extends Extras = {},
        const Options extends Omit<FindOptions<Object, Objects, "many", Computed>, "limit"> &
            ReadOptions = {},
    >(
        options?: FindInput<Object, Objects, Options, Computed, ReadOptions> & ReadOptions,
    ): ObjectQuery<FindResult<Object, Objects, Options> | undefined> {
        // narrow the read to its first row
        const first = { ...this.#narrowed(options ?? {}), limit: 1 };
        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- the source selects each row as the options ask
        const typed = (row: FindResult) => row as FindResult<Object, Objects, Options>;

        return ObjectQuery.of(
            this.object,
            first,
            this.#source.connection,
            () =>
                Subscription.map(this.#source.rows(this.object, first), ([item]) =>
                    item === undefined ? undefined : typed(item),
                ),
            async () => {
                const [item] = await this.#source.find(this.object, first);

                return item === undefined ? undefined : typed(item);
            },
        );
    }

    /** Get one object by its identifier or key, refusing a missing one. */
    get<
        const Computed extends Extras = {},
        const Options extends Pick<
            FindOptions<Object, Objects, "many", Computed>,
            "columns" | "with" | "extras"
        > = {},
    >(
        reference: Pick<ObjectReference, "id"> & Partial<Pick<ObjectReference, "scope">>,
        options?: FindInput<Object, Objects, Options, Computed>,
    ): ObjectQuery<FindResult<Object, Objects, Options>> {
        // read the addressed object in its scope, else every scope, in every phase
        const opened: Omit<ObjectQueryInput, "object" | "package"> = {
            ...options,
            ...this.object.lifecycle.everyPhase,
            scope: reference.scope ?? EVERY_SCOPE,
            where: this.object.address.match(reference.scope, reference.id),
            limit: 1,
        };
        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- the source selects each row as the options ask
        const typed = (row: FindResult) => row as FindResult<Object, Objects, Options>;

        // refuse a missing object
        const require = <Item>(item: Item | undefined): Item => {
            if (item === undefined) {
                throw CallError.missing(this.object.name, reference.id);
            }

            return item;
        };

        return ObjectQuery.of(
            this.object,
            opened,
            this.#source.connection,
            () => {
                // wait for the home before refusing an object the device lacks
                const live = this.#source.rows(this.object, opened);
                const found = Subscription.whole(live, (items) => items.length > 0);

                return Subscription.map(found, ([item]) => typed(require(item)));
            },
            async () => {
                const [item] = await this.#source.get(this.object, opened, [reference]);

                return typed(require(item));
            },
        );
    }

    /** Get objects by identifier or key in one read. */
    getMany<
        const Computed extends Extras = {},
        const Options extends Pick<
            FindOptions<Object, Objects, "many", Computed>,
            "columns" | "with" | "extras"
        > = {},
    >(
        references: readonly (Pick<ObjectReference, "id"> &
            Partial<Pick<ObjectReference, "scope">>)[],
        options?: FindInput<Object, Objects, Options, Computed>,
    ): ObjectQuery<readonly FindResult<Object, Objects, Options>[]> {
        // read the addressed objects in every scope and phase
        const addressed = references.map(({ scope, id }) => this.object.address.match(scope, id));
        const opened: Omit<ObjectQueryInput, "object" | "package"> = {
            ...options,
            ...this.object.lifecycle.everyPhase,
            scope: EVERY_SCOPE,
            where: { OR: addressed },
        };
        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- the source selects each row as the options ask
        const typed = (row: FindResult) => row as FindResult<Object, Objects, Options>;

        return ObjectQuery.of(
            this.object,
            opened,
            this.#source.connection,
            () => {
                const live = this.#source.rows(this.object, opened);

                return Subscription.map(live, (items) => items.map(typed));
            },
            async () => (await this.#source.get(this.object, opened, references)).map(typed),
        );
    }

    /**
     * Group the objects a layout shows by its field or a property, empty groups too.
     *
     * A limit counts for each group, which enums alone may group.
     */
    groups<
        const Computed extends Extras = {},
        const Options extends FindOptions<Object, Objects, "many", Computed> & ReadOptions = {},
    >(
        options: FindInput<Object, Objects, Options, Computed, ReadOptions> &
            ReadOptions & { readonly layout: Layout },
        properties: Readonly<Record<string, Field>> = {},
    ): ObjectQuery<readonly ObjectGroup<FindResult<Object, Objects, Options>>[]> {
        // read the layout's rows, up to the limit in each group
        const { layout } = options;
        const object: ObjectType = this.object;
        const groupBy = Layout.values(layout);
        const isEach = options.limit !== undefined && groupBy.length > 0;
        const narrowed = this.#narrowed(options);
        const isTree =
            options.limit !== undefined && layout.children === "tree" && object.tree !== undefined;
        const rows = this.#find<Options>(
            {
                ...(isTree ? this.#withTree(narrowed) : narrowed),
                ...(isEach ? { limitBy: groupBy } : {}),
            },
            (items) => (isTree ? this.#flatten(items, narrowed) : items),
        );
        const listed = this.#listings(layout, properties);

        return ObjectQuery.of(
            this.object,
            { ...rows.options, groupBy },
            this.#source.connection,
            () => listed(rows.subscribe(), (items) => items),
        ).map(({ value, listings }) =>
            // group the objects by their values
            groupBy.length === 0
                ? [ObjectGroup.all(value)]
                : object.groups(layout, value, listings, properties),
        );
    }

    /** Add the objects above and below each object of a tree to a query. */
    #withTree(
        query: Omit<ObjectQueryInput, "object" | "package">,
    ): Omit<ObjectQueryInput, "object" | "package"> {
        const { where = {}, orderBy, with: included = {} } = query;
        const related = {
            where,
            ...(orderBy === undefined ? {} : { orderBy }),
            with: included,
        };

        return { ...query, with: { ...included, ancestors: related, descendants: related } };
    }

    /** List the objects of a tree beside those above and below them, each once, in an order. */
    #flatten(
        rows: readonly FindResult[],
        query: Omit<ObjectQueryInput, "object" | "package">,
    ): readonly FindResult[] {
        // take each object once
        const { orderBy = this.object.order ?? {} } = query;
        const items = new Map<unknown, FindResult>();
        for (const { ancestors, descendants, ...row } of rows) {
            // refuse a tree read without those above or below
            if (!Array.isArray(ancestors) || !Array.isArray(descendants)) {
                throw new TypeError(`objects of type '${this.object.name}' lack their tree`);
            }
            const above: readonly FindResult[] = ancestors;
            const below: readonly FindResult[] = descendants;
            for (const item of [row, ...above, ...below]) {
                items.set(item["id"], item);
            }
        }

        // find the values that store the columns to sort by, such as a parent's
        const { table } = this.object;
        const order = Order.complete(Order.of(table[TABLE].order(orderBy)), table);
        const sorted = new Set(order.map(({ column }) => column));
        const composites = Object.entries(table[TABLE].composites).filter(([, stored]) =>
            stored.columns.some((column) => sorted.has(column)),
        );
        const rowOf = (item: FindResult): Row => {
            const written = composites.map(([name, stored]) => {
                // take the parts of the value from an object included in its place
                const value = schema.looseObject({}).nullable().parse(item[name]);
                const isWhole = value === null || !(stored instanceof Composite);
                const parts = isWhole
                    ? value
                    : Object.fromEntries(
                          Object.entries(value).filter(([part]) =>
                              Object.hasOwn(stored.parts, part),
                          ),
                      );
                const columns = stored.write(name, schema.json().parse(parts), item);
                stored.requireStored(name, columns);

                return columns;
            });

            return Row.parse(Object.assign({ ...item }, ...written));
        };

        // sort them as one list
        const compare = Order.comparator(order, table);

        return [...items.values()]
            .map((item) => ({ item, row: rowOf(item) }))
            .toSorted((left, right) => compare(left.row, right.row))
            .map(({ item }) => item);
    }

    /** Join a read with the values its layout groups by, once they have each row's. */
    #listings(
        layout: Layout,
        properties: Readonly<Record<string, Field>>,
    ): <Value>(
        read: Subscription<Value>,
        rowsOf: (value: Value) => readonly JsonObject[],
    ) => Subscription<{
        readonly value: Value;
        readonly listings: readonly ObjectGroupListing[];
    }> {
        // list each level's values: its choices, else its referenced objects read live, else none
        const object: ObjectType = this.object;
        const levels = Layout.values(layout).map((by) => {
            const listed = object.groupValues(layout, by, properties);
            const target = object.grouping(layout, by, properties).field.target?.();

            return listed === undefined && target !== undefined
                ? { by, objects: Collection.of(this.#source, target, this.#context).findMany() }
                : { by, listed };
        });

        return (read, rowsOf) => {
            const start = Subscription.map(read, (value) => ({
                value,
                listings: new Array<ObjectGroupListing>(),
            }));

            return levels.reduce((joined, { by, objects, listed }) => {
                // take the listed choices as they are
                if (objects === undefined) {
                    return Subscription.map(joined, ({ value, listings }) => ({
                        value,
                        listings: listings.concat([listed]),
                    }));
                }

                // join the objects, and wait for the group of every row
                const grouped = Subscription.join(joined, objects.subscribe(), (earlier, found) => {
                    const { value, listings } = earlier;
                    const rows = rowsOf(value);

                    return {
                        value,
                        listings: listings.concat([found]),
                        hasGroups: object.hasGroups(layout, by, rows, found, properties),
                    };
                });

                return Subscription.whole(grouped, ({ hasGroups }) => hasGroups);
            }, start);
        };
    }

    /** Measure a layout's count and totals of all its objects and of each group. */
    totals(
        options: { readonly where?: ConditionOf<Object, Objects> } & ReadOptions & {
                readonly layout: Layout;
            },
    ): ObjectQuery<ObjectTotals> {
        const { layout } = options;

        return this.#measured(options).map(
            ({ value, listings }) => new ObjectTotals(this.object, layout, value, listings),
        );
    }

    /** Measure a layout's totals by the start of each bucket, none for a bucket without objects. */
    totalsBy<Start extends BucketStart>(
        options: BucketOptions<Start, Object, Objects>,
    ): ObjectQuery<ReadonlyMap<Start, ObjectTotals>> {
        // measure each group of the layout in each bucket
        const { name, starts, ...narrowed } = options;
        const bucket = Expression.bucket(Expression.column(name), starts);

        return this.#measured(narrowed, bucket).map(({ value, listings }) => {
            // split the measured groups, leaving out those before the first bucket
            const levels = value.map((groups) => Map.groupBy(groups, ({ group }) => group[BUCKET]));
            const measured = starts.filter((start) => levels[0]?.has(start) === true);

            return new Map(
                measured.map((start) => {
                    const own = levels.map((groups) => groups.get(start) ?? []);

                    return [start, new ObjectTotals(this.object, narrowed.layout, own, listings)];
                }),
            );
        });
    }

    /** Measure a layout by no field, then by one more of its fields at each depth. */
    #measured(
        options: { readonly where?: ConditionOf<Object, Objects> } & ReadOptions & {
                readonly layout: Layout;
            },
        bucket?: Expression,
    ): ObjectQuery<{
        readonly value: readonly (readonly ObjectAggregateGroup[])[];
        readonly listings: readonly ObjectGroupListing[];
    }> {
        // measure each depth, each in every bucket when given
        const { layout } = options;
        const values = ObjectTotals.measures(layout);
        const outer = bucket === undefined ? [] : [BUCKET];
        const fields = Layout.values(layout);
        const levels = [0, ...fields.map((_by, index) => index + 1)].map((depth) =>
            this.aggregate({
                ...options,
                ...(bucket === undefined ? {} : { extras: { [BUCKET]: bucket } }),
                values,
                groupBy: [...outer, ...fields.slice(0, depth)],
            }),
        );

        // take the whole layout's measure first
        const listed = this.#listings(layout, {});
        const [first, ...rest] = levels;
        const whole = present(first, "the measure of the whole layout");

        // join each depth's groups live
        const follow = () => {
            const start = Subscription.map(
                whole.subscribe(),
                (groups): readonly (readonly ObjectAggregateGroup[])[] => [groups],
            );

            const measured = rest.reduce(
                (read, level) =>
                    Subscription.join(read, level.subscribe(), (earlier, groups) =>
                        earlier.concat([groups]),
                    ),
                start,
            );

            return listed(measured, (measures) => ObjectTotals.rows(measures));
        };

        return ObjectQuery.of(
            this.object,
            present(levels.at(-1), "the measure of the innermost groups").options,
            this.#source.connection,
            follow,
            undefined,
            ({ value }) => value.every((groups) => groups.length === 0),
        );
    }

    /** Count a layout's objects by each value of a field, as a facet beside them shows. */
    facet(
        options: {
            readonly name: string;
            readonly where?: ConditionOf<Object, Objects>;
        } & ReadOptions & { readonly layout: Layout },
    ): ObjectQuery<ObjectFacet> {
        // count the objects by the field, or by the type it refers to
        const { name, layout, where, scope, window, phase } = options;
        const object: ObjectType = this.object;
        const counted = this.aggregate({
            layout,
            groupBy: Object.values(object.typeColumns(name) ?? [name]),
            values: { count: { function: "count" } },
            ...(where === undefined ? {} : { where }),
            ...(scope === undefined ? {} : { scope }),
            ...(window === undefined ? {} : { window }),
            ...(phase === undefined ? {} : { phase }),
        });

        // read the counts as the facet's values, live
        return counted.map((groups) => new ObjectFacet(object, layout, name, groups));
    }

    /** Count a layout's objects by the start of their bucket, those before the first left out. */
    countBy<Start extends BucketStart>(
        options: BucketOptions<Start, Object, Objects>,
    ): ObjectQuery<ReadonlyMap<Start, number>> {
        // measure the count alone
        const { groupBy: _groupBy, totals: _totals, ...layout } = options.layout;

        return this.totalsBy({ ...options, layout }).map(
            (buckets) => new Map([...buckets].map(([start, totals]) => [start, totals.count()])),
        );
    }

    /** Measure the objects per group, narrowed by a layout when given. */
    aggregate<const Options extends AggregateOptions<Object, Objects>>(
        options: Options & ReadOptions & { readonly extras?: Extras },
    ): ObjectQuery<readonly ObjectAggregateGroup<Options>[]> {
        // measure the groups the options ask for, within the layout's objects
        const opened: AggregateOptions<ObjectType, ObjectType> &
            ReadOptions & { readonly extras?: Extras } = options;
        const { scope, layout, window, phase, where, extras, ...aggregate } = opened;
        const narrowed = this.#narrowed({
            ...(where === undefined ? {} : { where }),
            ...(scope === undefined ? {} : { scope }),
            ...(layout === undefined ? {} : { layout }),
            ...(window === undefined ? {} : { window }),
        });
        const object: ObjectType = this.object;
        const groupBy = aggregate.groupBy ?? [];
        const asked = {
            ...(narrowed.where === undefined ? {} : { where: narrowed.where }),
            ...(scope === undefined ? {} : { scope }),
            ...(phase === undefined ? {} : QueryPhase.only(phase)),
            ...(extras === undefined ? {} : { extras }),
            aggregate: { ...aggregate, groupBy: object.stored(groupBy) },
        };

        // read each group's values as rows store them, a reference whole
        const shape = (rows: readonly sync.AggregateGroup[]) =>
            rows.map((row) =>
                mapValues<ObjectAggregateGroup, ObjectAggregateGroup<Options>>(
                    { group: object.composed(groupBy, row.group), values: row.values },
                    (value) => value,
                ),
            );

        // measure the groups
        return ObjectQuery.of(
            this.object,
            asked,
            this.#source.connection,
            () => Subscription.map(this.#source.results(this.object, asked), shape),
            async () => shape(await this.#source.measure(this.object, asked)),
            (groups) => groups.length === 0,
        );
    }

    /** Start sending a file to the store keeping the objects. */
    upload(body: UploadSource, input: UploadInput): Upload {
        return this.#source.upload(this.object, body, input);
    }

    /** Narrow a read to what its layout shows. */
    #narrowed(
        options: Omit<ObjectQueryInput, "object" | "package"> & ReadOptions,
    ): Omit<ObjectQueryInput, "object" | "package"> {
        // bind the caller the condition compares with, its times left to each read
        const { layout, window, phase, where, ...others } = options;
        const given = {
            ...others,
            ...(where === undefined
                ? {}
                : { where: ActionContext.bindVariables(where, this.#context) }),
        };

        // select the phase's objects alone, then narrow to what the layout shows where it runs
        const query = phase === undefined ? given : { ...given, ...QueryPhase.only(phase) };

        return layout === undefined
            ? query
            : this.object.narrow(layout, query, this.#context(), window);
    }

    /** Define each collection on a client by its key, refusing a key the client already has. */
    static define(
        client: object,
        collections: Readonly<Record<string, ObjectCollection<ObjectType, ObjectType>>>,
    ): void {
        for (const [key, collection] of Object.entries(collections)) {
            if (key in client) {
                throw new TypeError(`object key '${key}' is invalid: taken by a client member`);
            }
            Object.defineProperty(client, key, { value: collection, enumerable: true });
        }
    }

    /** Read and call a package's object types over a store connection. */
    static connection<const Handle extends { readonly objects: object }>(
        handle: Handle,
        connection: ObjectConnection,
    ): ObjectClient<ObjectsOf<Handle>> {
        return Collection.#link(handle, ObjectTransport.connection(connection));
    }

    /** Read and call a package's object types once over HTTP at an endpoint, by key. */
    static http<const Handle extends ClientTarget<ProcedureRouter> & { readonly objects: object }>(
        target: Handle,
        options: ClientOptions,
        environment: Environment,
    ): ObjectClient<ObjectsOf<Handle>> {
        return Collection.#link(target, ObjectTransport.http(target, options, environment));
    }

    /** Read and call a package's object types over a transport. */
    static #link<const Handle extends { readonly objects: object }>(
        handle: Handle,
        transport: ObjectTransport,
    ): ObjectClient<ObjectsOf<Handle>> {
        // refuse layouts
        const link = new ObjectLink(transport);
        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- a package's objects are its object types by route key
        const objects = handle.objects as ObjectsOf<Handle>;

        return Collection.each(link, objects, () => {
            throw ObjectError.of("LAYOUT_INVALID", "layout is invalid: a link reads no layouts");
        });
    }
}

/** One object type's objects: found, counted and grouped once or live, changed by its methods. */
export const ObjectCollection = Collection;

/** Refuse exact time comparisons outside a field's ordered comparison on a live read. */
function requireLiveQueryTimes(
    object: ObjectType,
    query: Pick<ObjectQueryInput, "where">,
    moment: Moment,
): void {
    // count valid ordered comparisons on the type's own fields
    const fields = Namespace.fields(object.table, { extras: object.rollups });
    const compared = Predicate.times(Condition.resolve(query.where ?? {}, fields));
    const ordered = compared.filter(
        ({ operator, time }) => QueryTime.isOrdered(operator) && time.next(moment) === undefined,
    );

    // refuse a time on a relation, or one an equality compares
    const read = QueryTime.read(query.where ?? {}).filter(
        (time) => time.next(moment) === undefined,
    );
    if (read.length > ordered.length) {
        throw ObjectError.of(
            "READ_INVALID",
            `live read of '${object.name}' is invalid: compares now outside a field's lt, lte, gt or gte`,
        );
    }
}
