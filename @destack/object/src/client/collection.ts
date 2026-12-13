import type { ActionContext } from "../declare/template.ts";
import type { Extras } from "@destack/db";
import type { Environment } from "@destack/environment";
import {
    type JsonObject,
    type JsonValue,
    mapValues,
    present,
    type TimeScale,
} from "@destack/schema";
import type * as sync from "@destack/sync";
import type { AggregateGroup, ObjectReference } from "@destack/sync";
import { CallError } from "../error/call.ts";
import { ObjectError } from "../error/error.ts";
import { COLLECTION_READS, type CollectionRead, Method } from "../method/method.ts";
import type { CallInput, MethodOutput, MutationName, QueryName } from "../method/procedure.ts";
import type { Field } from "../field/field.ts";
import type { ObjectType } from "../object/object.ts";
import { ObjectGroup, type ObjectGroupListing, type ObjectView } from "../presentation/view.ts";
import { ObjectFacet } from "../presentation/facet.ts";
import { ObjectTotals } from "../presentation/totals.ts";
import type {
    AggregateOptions,
    ConditionOf,
    FindInput,
    FindOptions,
    FindResult,
} from "../query/item.ts";
import type { ObjectQueryInput } from "../replica/replica.ts";
import type { Submission } from "./submission.ts";
import type { ProcedureRouter } from "../procedure/index.ts";
import { ObjectLink, ObjectTransport } from "./link.ts";
import type { ClientOptions, ClientTarget, ObjectsOf } from "./package.ts";
import { Subscription, ObjectQuery, type SubscribeOptions } from "./query.ts";
import type { Observable } from "./observable.ts";
import type { ObjectConnection } from "../replica/connection.ts";
import type { ObjectConnectionState } from "../replica/remote.ts";
import type { Upload, UploadInput, UploadSource } from "../file/client.ts";

/** One group of an aggregate's objects: its fields' values as rows store them, and its measures. */
export type ObjectAggregateGroup<Options extends sync.Aggregate = sync.Aggregate> = {
    /** The values of the group fields, a reference whole. */
    readonly group: { readonly [Name in keyof AggregateGroup<Options>["group"]]: JsonValue };
    /** The measures, by name. */
    readonly values: AggregateGroup<Options>["values"];
};

/** What a read takes beside its query: the scope it reads, and the view it shows. */
export interface ReadOptions {
    /** The scope the read reads, on a replica every followed one when absent. */
    readonly scope?: string;
    /** The view whose filter, order and nesting the read takes on. */
    readonly view?: ObjectView;
    /** The window a calendar or timeline view reads. */
    readonly window?: TimeScale;
}

/** Where a collection's reads and calls go: a replica followed live, a server's view, or HTTP. */
export interface ObjectSource {
    /** Whether the remote that makes the source's queries whole answers now. */
    readonly connection: Observable<ObjectConnectionState>;
    /** Follow a query's objects live, each selected and nested as the query asks. */
    readonly rows: (
        object: ObjectType,
        query: Omit<ObjectQueryInput, "object" | "package">,
        options: SubscribeOptions,
        scope?: string,
    ) => Subscription<readonly FindResult[]>;
    /** Follow an aggregate query's groups live. */
    readonly results: (
        object: ObjectType,
        query: Omit<ObjectQueryInput, "object" | "package">,
        options: SubscribeOptions,
        scope?: string,
    ) => Subscription<readonly sync.AggregateGroup[]>;
    /** Find a query's items once in a scope, each nested and selected as the query asks. */
    readonly find: (
        object: ObjectType,
        query: Omit<ObjectQueryInput, "object" | "package">,
        scope?: string,
    ) => Promise<readonly FindResult[]>;
    /** Get the objects a query addresses by reference, resolving identifiers and keys. */
    readonly get: (
        object: ObjectType,
        query: Omit<ObjectQueryInput, "object" | "package">,
        references: readonly { readonly scope?: string; readonly id: string }[],
    ) => Promise<readonly FindResult[]>;
    /** Measure an aggregate query's groups once in a scope. */
    readonly measure: (
        object: ObjectType,
        query: Omit<ObjectQueryInput, "object" | "package">,
        scope?: string,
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
    /** Read where views bind their conditions: the person and the time. */
    readonly #context: () => ActionContext;

    /** Read one object type through a source, and call each method a client may call. */
    private constructor(source: ObjectSource, object: Object, context: () => ActionContext) {
        // read through the source, binding views where they run
        this.#source = source;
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
        options?: FindInput<Object, Objects, Options, Computed> & ReadOptions,
    ): ObjectQuery<readonly FindResult<Object, Objects, Options>[]> {
        // narrow the read by its view, and live rows by its scope, each row typed as the options select it
        const opened = this.#narrowed(options ?? {});
        const scoped = Collection.scoped(opened, options?.scope);
        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- the source selects each row as the options ask
        const typed = (row: FindResult) => row as FindResult<Object, Objects, Options>;

        return ObjectQuery.of(
            this.object,
            scoped,
            this.#source.connection,
            (subscribed) => {
                const live = this.#source.rows(this.object, scoped, subscribed, options?.scope);

                return Subscription.map(live, (items) => items.map(typed));
            },
            async () => (await this.#source.find(this.object, opened, options?.scope)).map(typed),
        );
    }

    /** Find the first object meeting the options, with its relations. */
    findFirst<
        const Computed extends Extras = {},
        const Options extends Omit<FindOptions<Object, Objects, "many", Computed>, "limit"> &
            ReadOptions = {},
    >(
        options?: FindInput<Object, Objects, Options, Computed> & ReadOptions,
    ): ObjectQuery<FindResult<Object, Objects, Options> | undefined> {
        // narrow the read by its view to its first row, and live rows by its scope, typed as the options select it
        const first = { ...this.#narrowed(options ?? {}), limit: 1 };
        const scoped = Collection.scoped(first, options?.scope);
        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- the source selects each row as the options ask
        const typed = (row: FindResult) => row as FindResult<Object, Objects, Options>;

        return ObjectQuery.of(
            this.object,
            scoped,
            this.#source.connection,
            (subscribed) => {
                const live = this.#source.rows(this.object, scoped, subscribed, options?.scope);

                return Subscription.map(live, ([item]) =>
                    item === undefined ? undefined : typed(item),
                );
            },
            async () => {
                const [item] = await this.#source.find(this.object, first, options?.scope);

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
        // read the object its identifier or key addresses, wherever the caller may read
        const opened: Omit<ObjectQueryInput, "object" | "package"> = {
            ...options,
            scopes: "every",
            where: this.object.match(reference.scope, reference.id),
            limit: 1,
        };
        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- the source selects each row as the options ask
        const typed = (row: FindResult) => row as FindResult<Object, Objects, Options>;

        // refuse a reference to no object the caller can read, as its home does
        const require = <Item>(item: Item | undefined): Item => {
            if (item === undefined) {
                throw CallError.http("NOT_FOUND", {
                    message: `${this.object.name} '${reference.id}' not found`,
                });
            }

            return item;
        };

        return ObjectQuery.of(
            this.object,
            opened,
            this.#source.connection,
            (subscribed) => {
                const live = this.#source.rows(this.object, opened, subscribed);

                return Subscription.map(live, ([item]) => typed(require(item)));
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
        // read every object the references address, wherever the caller may read
        const addressed = references.map(({ scope, id }) => this.object.match(scope, id));
        const opened: Omit<ObjectQueryInput, "object" | "package"> = {
            ...options,
            scopes: "every",
            where: { OR: addressed },
        };
        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- the source selects each row as the options ask
        const typed = (row: FindResult) => row as FindResult<Object, Objects, Options>;

        return ObjectQuery.of(
            this.object,
            opened,
            this.#source.connection,
            (subscribed) => {
                const live = this.#source.rows(this.object, opened, subscribed);

                return Subscription.map(live, (items) => items.map(typed));
            },
            async () => (await this.#source.get(this.object, opened, references)).map(typed),
        );
    }

    /** Group the objects a view shows by its field or a property, empty groups too. */
    groups<
        const Computed extends Extras = {},
        const Options extends FindOptions<Object, Objects, "many", Computed> & ReadOptions = {},
    >(
        options: FindInput<Object, Objects, Options, Computed> &
            ReadOptions & { readonly view: ObjectView },
        properties: Readonly<Record<string, Field>> = {},
    ): ObjectQuery<readonly ObjectGroup<FindResult<Object, Objects, Options>>[]> {
        // read the view's rows
        const { view } = options;
        const object: ObjectType = this.object;
        const rows = this.findMany<Computed, Options>(options);

        // list each level's values: its choices, else its referenced objects read live, else none
        const levels = (view.groupBy ?? []).map((by) => {
            const listed = object.groupValues(view, by, properties);
            const target = object.grouping(view, by, properties).field.target?.();

            return listed === undefined && target !== undefined
                ? Collection.of(this.#source, target, this.#context).findMany()
                : listed;
        });

        // join the rows with each level's listing, its objects read live, then group them
        return ObjectQuery.of(this.object, rows.options, this.#source.connection, (subscribed) => {
            const start = Subscription.map(rows.subscribe(subscribed), (items) => ({
                items,
                listings: new Array<ObjectGroupListing>(),
            }));

            return levels.reduce(
                (read, level) =>
                    level instanceof ObjectQuery
                        ? Subscription.join(
                              read,
                              level.subscribe(subscribed),
                              (earlier, found) => ({
                                  items: earlier.items,
                                  listings: earlier.listings.concat([found]),
                              }),
                          )
                        : Subscription.map(read, (earlier) => ({
                              items: earlier.items,
                              listings: earlier.listings.concat([level]),
                          })),
                start,
            );
        }).map(({ items, listings }) =>
            // group them, all in one group for a view grouping none
            levels.length === 0
                ? [ObjectGroup.all(items)]
                : object.groups(view, items, listings, properties),
        );
    }

    /** Measure a view's totals for the whole view and each group, one grouped read per depth. */
    totals(
        options: { readonly where?: ConditionOf<Object, Objects> } & ReadOptions & {
                readonly view: ObjectView;
            },
    ): ObjectQuery<ObjectTotals> {
        // measure the view's totals by no field, then by one more of its fields at each depth
        const { view, where, scope, window } = options;
        const values = view.totals ?? {};
        const groupBy = view.groupBy ?? [];
        const depths = [0, ...groupBy.map((_by, index) => index + 1)];
        const levels = depths.map((depth) =>
            this.aggregate({
                view,
                values,
                groupBy: groupBy.slice(0, depth),
                ...(where === undefined ? {} : { where }),
                ...(scope === undefined ? {} : { scope }),
                ...(window === undefined ? {} : { window }),
            }),
        );

        // join each depth's groups live into the totals
        const object: ObjectType = this.object;
        const [first, ...rest] = levels;
        const whole = present(first, "the measure of the whole view");

        return ObjectQuery.of(this.object, whole.options, this.#source.connection, (subscribed) => {
            const start = Subscription.map(
                whole.subscribe(subscribed),
                (groups): readonly (readonly ObjectAggregateGroup[])[] => [groups],
            );

            return rest.reduce(
                (read, level) =>
                    Subscription.join(read, level.subscribe(subscribed), (earlier, groups) =>
                        earlier.concat([groups]),
                    ),
                start,
            );
        }).map((read) => new ObjectTotals(object, view, read));
    }

    /** Count a view's objects by each value of a field, as a facet beside them shows. */
    facet(
        options: {
            readonly name: string;
            readonly where?: ConditionOf<Object, Objects>;
        } & ReadOptions & { readonly view: ObjectView },
    ): ObjectQuery<ObjectFacet> {
        // count the objects by the field
        const { name, view, where, scope, window } = options;
        const counted = this.aggregate({
            view,
            groupBy: [name],
            values: { count: { function: "count" } },
            ...(where === undefined ? {} : { where }),
            ...(scope === undefined ? {} : { scope }),
            ...(window === undefined ? {} : { window }),
        });

        // read the counts as the facet's values, live
        const object: ObjectType = this.object;

        return counted.map((groups) => new ObjectFacet(object, view, name, groups));
    }

    /** Measure the objects per group, narrowed by a view when given. */
    aggregate<const Options extends AggregateOptions<Object, Objects>>(
        options: Options & ReadOptions,
    ): ObjectQuery<readonly ObjectAggregateGroup<Options>[]> {
        // measure the groups the options ask for, within the view's objects
        const opened: AggregateOptions<ObjectType, ObjectType> & ReadOptions = options;
        const { scope, view, window, where, ...aggregate } = opened;
        const narrowed = this.#narrowed({
            ...(where === undefined ? {} : { where }),
            ...(scope === undefined ? {} : { scope }),
            ...(view === undefined ? {} : { view }),
            ...(window === undefined ? {} : { window }),
        });
        const object: ObjectType = this.object;
        const groupBy = aggregate.groupBy ?? [];
        const asked = {
            ...(narrowed.where === undefined ? {} : { where: narrowed.where }),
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

        // measure live groups by the scope's rows, and once through the source, which reads the scope its own way
        const scoped = Collection.scoped(asked, scope);

        return ObjectQuery.of(
            this.object,
            scoped,
            this.#source.connection,
            (subscribed) =>
                Subscription.map(
                    this.#source.results(this.object, scoped, subscribed, scope),
                    shape,
                ),
            async () => shape(await this.#source.measure(this.object, asked, scope)),
        );
    }

    /** Start sending a file to the store keeping the objects. */
    upload(body: UploadSource, input: UploadInput): Upload {
        return this.#source.upload(this.object, body, input);
    }

    /** Narrow a read to what its view shows where it runs, leaving it as it is without one. */
    #narrowed(
        options: Omit<ObjectQueryInput, "object" | "package"> & ReadOptions,
    ): Omit<ObjectQueryInput, "object" | "package"> {
        // narrow to what the view shows where it runs, leaving the scope to the reads
        const { scope: _scope, view, window, ...query } = options;

        return view === undefined
            ? query
            : this.object.viewed(view, query, this.#context(), window);
    }

    /** Narrow a query to the rows living in a scope, for a replica holding several scopes. */
    static scoped(
        query: Omit<ObjectQueryInput, "object" | "package">,
        scope: string | undefined,
    ): Omit<ObjectQueryInput, "object" | "package"> {
        return scope === undefined
            ? query
            : {
                  ...query,
                  where: query.where === undefined ? { scope } : { AND: [query.where, { scope }] },
              };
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
        // refuse views
        const link = new ObjectLink(transport);
        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- a package's objects are its object types by route key
        const objects = handle.objects as ObjectsOf<Handle>;

        return Collection.each(link, objects, () => {
            throw ObjectError.of("VIEW_INVALID", "view is invalid: a link reads no views");
        });
    }
}

/** One object type's objects: found, counted and grouped once or live, changed by its methods. */
export const ObjectCollection = Collection;
