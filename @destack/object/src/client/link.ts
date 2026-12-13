import type { Environment } from "@destack/environment";
import { type JsonObject, JsonValue, mapValues, present, schema } from "@destack/schema";
import * as sync from "@destack/sync";
import { RequestId } from "@destack/sync";
import { ObjectError } from "../error/error.ts";
import { Method } from "../method/method.ts";
import { ListPage, MAX_PAGE_LIMIT } from "../method/page.ts";
import { LIST_METHOD, type ObjectType } from "../object/object.ts";
import type { ProcedureRouter } from "../procedure/index.ts";
import type { FindResult } from "../query/item.ts";
import { ListFields, type ObjectQueryInput } from "../replica/replica.ts";
import { Submission } from "./submission.ts";
import type { ObjectSource } from "./collection.ts";
import { type ClientOptions, type ClientTarget, procedureCall } from "./package.ts";
import { Observable } from "./observable.ts";
import { Subscription, type SubscribeOptions } from "./query.ts";
import type { ObjectConnection } from "../replica/connection.ts";
import { ObjectConnectionState } from "../replica/remote.ts";

/** The field naming a change's request, which its home deduplicates retries by. */
const REQUEST_FIELD = "requestId";

/** A page of a list method as it arrives: its rows, its cursor and what it includes. */
const ARRIVED_PAGE = ListPage.schema(schema.jsonObject()).extend(ListFields);

/** A list page as it arrives. */
type ArrivedPage = schema.Infer<typeof ARRIVED_PAGE>;

/** How a link reaches a package's methods: over HTTP, or over a store connection. */
export interface ObjectTransport {
    /** The transport's connection state. */
    readonly connection: Observable<ObjectConnectionState>;
    /** Call a method that changes objects. */
    readonly change: (object: ObjectType, name: string, input: JsonObject) => Promise<unknown>;
    /** Call a method that reads, or start a streaming method's values. */
    readonly ask: (
        object: ObjectType,
        name: string,
        input: JsonObject,
        options?: { readonly signal?: AbortSignal },
    ) => Promise<unknown>;
    /** Stream a list call's page on each commit until the signal aborts. */
    readonly watch: (
        object: ObjectType,
        name: string,
        input: JsonObject,
        signal: AbortSignal,
    ) => AsyncIterable<unknown>;
}

/** The transports of links. */
export const ObjectTransport = {
    /** Reach a package's procedures over HTTP, refusing live reads. */
    http(
        target: ClientTarget<ProcedureRouter>,
        options: ClientOptions,
        environment: Environment,
    ): ObjectTransport {
        const procedure = procedureCall(target, options, environment);
        const writerId = RequestId.create(environment);

        return {
            connection: new Observable<ObjectConnectionState>(ObjectConnectionState.online),
            change: (object, name, input) => {
                // name the request for the home to deduplicate, or the writer of an ephemeral object
                const named =
                    object.storage === "ephemeral"
                        ? { writerId }
                        : { [REQUEST_FIELD]: RequestId.create(environment) };

                return procedure([object.key, name], { ...named, ...input });
            },
            ask: (object, name, input, asked) => procedure([object.key, name], input, asked),
            watch: (object) => {
                throw ObjectError.of(
                    "READ_INVALID",
                    `live read of '${object.name}' over HTTP is invalid: must use a replica or a store connection`,
                );
            },
        };
    },

    /** Reach a package's store over a connection. */
    connection(connection: ObjectConnection): ObjectTransport {
        return {
            connection: connection.connection,
            change: (object, name, input) => connection.run(object, name, input),
            ask: async (object, name, input, asked) =>
                object.method(name).isStreaming === true
                    ? connection.watch(object, name, input, asked?.signal)
                    : await connection.run(object, name, input),
            watch: (object, name, input, signal) => connection.watch(object, name, input, signal),
        };
    },
};

/** A package's methods over a transport. */
export class ObjectLink implements ObjectSource {
    /** Reach the package's methods. */
    readonly #transport: ObjectTransport;

    /** Link a package's methods over a transport. */
    constructor(transport: ObjectTransport) {
        this.#transport = transport;
    }

    /** The transport's connection state. */
    get connection(): Observable<ObjectConnectionState> {
        return this.#transport.connection;
    }

    /** Follow a query's objects live over the type's list. */
    rows(
        object: ObjectType,
        query: Omit<ObjectQueryInput, "object" | "package">,
        _options: SubscribeOptions,
        scope?: string,
    ): Subscription<readonly FindResult[]> {
        return this.#watch(
            object,
            query,
            scope,
            (page) => ObjectLink.#select(page, query),
            () => this.find(object, query, scope),
        );
    }

    /** Follow an aggregate query's groups live over the type's list. */
    results(
        object: ObjectType,
        query: Omit<ObjectQueryInput, "object" | "package">,
        _options: SubscribeOptions,
        scope?: string,
    ): Subscription<readonly sync.AggregateGroup[]> {
        return this.#watch(
            object,
            query,
            scope,
            (page) => schema.array(sync.AggregateGroup).parse(page.groups ?? []),
            () => this.measure(object, query, scope),
        );
    }

    /** Refuse an upload, which goes to the store of a space a page is in. */
    upload(object: ObjectType): never {
        throw ObjectError.of(
            "FILE_INVALID",
            `upload of '${object.name}' over a link is invalid: must use a page's client`,
        );
    }

    /** Find a query's objects through the type's list, relations and extras in place. */
    async find(
        object: ObjectType,
        query: Omit<ObjectQueryInput, "object" | "package">,
        scope?: string,
    ): Promise<readonly FindResult[]> {
        // read each page, placing what it includes in each record
        const { columns: _columns, ...listed } = query;
        const found: FindResult[] = [];
        for await (const page of this.#pages(object, listed, scope)) {
            found.push(...ObjectLink.#select(page, query));
        }

        return found;
    }

    /** Get objects by reference: one plain object by its type's get, else by its list. */
    async get(
        object: ObjectType,
        query: Omit<ObjectQueryInput, "object" | "package">,
        references: readonly { readonly scope?: string; readonly id: string }[],
    ): Promise<readonly FindResult[]> {
        // read several objects, or relations and extras, through the list, which alone includes them
        const getter = Object.entries(object.methods).find(
            ([, method]) => method.kind === "get" && Method.isRouted(method),
        );
        const isPlain = query.with === undefined && query.extras === undefined;
        const [reference] = references;
        if (getter === undefined || !isPlain || reference === undefined || references.length > 1) {
            return await this.find(object, query, reference?.scope);
        }

        // else ask the type's get, its refusal being the home's answer
        const [name] = getter;
        const field = object.route.field;
        const scoped =
            field === undefined || reference.scope === undefined
                ? {}
                : { [field]: reference.scope };
        const input = ObjectLink.#scoped(object, name, { ...scoped, id: reference.id });
        const record = await this.#transport.ask(object, name, input);

        return [
            mapValues<JsonObject, FindResult>(schema.jsonObject().parse(record), (value) => value),
        ];
    }

    /** Measure an aggregate's groups from the one page its list answers. */
    async measure(
        object: ObjectType,
        query: Omit<ObjectQueryInput, "object" | "package">,
        scope?: string,
    ): Promise<readonly sync.AggregateGroup[]> {
        const [page] = await Array.fromAsync(this.#pages(object, query, scope));

        return schema.array(sync.AggregateGroup).parse(page?.groups ?? []);
    }

    /** Call a method that changes objects. */
    call(object: ObjectType, name: string, input: JsonObject): Submission<unknown> {
        const answered = this.#transport.change(
            object,
            name,
            ObjectLink.#scoped(object, name, input),
        );

        return new Submission(answered, answered);
    }

    /** Call a method that reads or streams. */
    ask(
        object: ObjectType,
        name: string,
        input: JsonObject,
        options?: { readonly signal?: AbortSignal },
    ): Promise<unknown> {
        return this.#transport.ask(object, name, ObjectLink.#scoped(object, name, input), options);
    }

    /** Read a type's list pages in a scope, up to the query's limit. */
    async *#pages(
        object: ObjectType,
        query: Omit<ObjectQueryInput, "object" | "package">,
        scope: string | undefined,
    ): AsyncGenerator<ArrivedPage> {
        // find the type's list method and the field it takes the scope in, refusing a read naming none
        const name = LIST_METHOD;
        const field = object.route.field;
        if (field !== undefined && scope === undefined) {
            throw ObjectError.of(
                "READ_INVALID",
                `read of '${object.name}' is invalid: missing scope`,
            );
        }
        const scoped = field === undefined ? {} : { [field]: scope };

        // read pages until the last one or the limit
        const { scopes: _scopes, ...listed } = query;
        const { limit = Infinity } = listed;
        let read = 0;
        let cursor: string | null = null;
        do {
            const size = Math.min(MAX_PAGE_LIMIT, limit - read);
            const paged = cursor === null ? {} : { cursor };
            const input = schema
                .jsonObject()
                .parse({ ...scoped, ...listed, limit: size, ...paged });
            const page = ARRIVED_PAGE.parse(await this.#transport.ask(object, name, input));
            yield page;
            read += page.items.length;
            cursor = page.cursor;
        } while (cursor !== null && read < limit);
    }

    /** Follow a query's pages live over the transport. */
    #watch<Value>(
        object: ObjectType,
        query: Omit<ObjectQueryInput, "object" | "package">,
        scope: string | undefined,
        shape: (page: ArrivedPage) => Value,
        read: () => Promise<Value>,
    ): Subscription<Value> {
        // refuse a read without a scope, then build the list input
        const name = LIST_METHOD;
        const field = object.route.field;
        if (field !== undefined && scope === undefined) {
            throw ObjectError.of(
                "READ_INVALID",
                `read of '${object.name}' is invalid: missing scope`,
            );
        }
        const scoped = field === undefined ? {} : { [field]: scope };
        const { columns: _columns, scopes: _scopes, ...listed } = query;
        const input = schema.jsonObject().parse({ ...scoped, ...listed });
        const transport = this.#transport;

        return {
            ready: Promise.resolve(),
            read,
            async *watch(signal) {
                // stream the list's pages in arrival order
                let sequence = 0;
                for await (const raw of transport.watch(object, name, input, signal)) {
                    sequence += 1;
                    yield {
                        value: shape(ARRIVED_PAGE.parse(raw)),
                        position: { log: "", epoch: "", sequence },
                    };
                }
            },
            close: async () => {},
        };
    }

    /** Project a page's records with their relations, extras and selected columns. */
    static #select(
        page: ArrivedPage,
        query: Omit<ObjectQueryInput, "object" | "package">,
    ): FindResult[] {
        // keep each object's selected columns, its relations and its extras
        const { columns } = query;
        const kept = new Set([
            ...Object.keys(query.with ?? {}),
            ...Object.keys(query.extras ?? {}),
        ]);
        const isPicked = Object.values(columns ?? {}).includes(true);
        const isKept = (name: string) =>
            kept.has(name) || (isPicked ? columns?.[name] === true : columns?.[name] !== false);

        // place extras and included relations in each record
        const extras = page.extras ?? {};
        const found: FindResult[] = [];
        for (const record of ObjectLink.#expanded(page)) {
            const id = schema.string().parse(record["id"]);
            const whole = { ...record, ...extras[id] };
            const selected = Object.entries(whole).flatMap(([name, value]): [string, JsonValue][] =>
                value === undefined || !isKept(name) ? [] : [[name, value]],
            );
            found.push(Object.fromEntries(selected));
        }

        return found;
    }

    /** Read a page's records with the records their relations include in place. */
    static #expanded(page: ArrivedPage): JsonObject[] {
        // read a record with each relation replaced by its records, a relation to none keeping its value
        const { records = {}, relations = {} } = page.included ?? {};
        const read = (id: string): JsonObject =>
            place(present(records[id], `the included record ${id}`));
        const place = (record: JsonObject): JsonObject => {
            const related = relations[schema.string().parse(record["id"])] ?? {};
            const entries = Object.entries(related).map(([name, value]): [string, JsonValue] => [
                name,
                value === null
                    ? (record[name] ?? null)
                    : typeof value === "string"
                      ? read(value)
                      : value.map((id) => read(id)),
            ]);

            return { ...record, ...Object.fromEntries(entries) };
        };

        return page.items.map((item) => place(item));
    }

    /** Read a call's input, refusing one without a scope. */
    static #scoped(object: ObjectType, name: string, input: JsonObject): JsonObject {
        const field = object.route.field;
        if (field !== undefined && input[field] === undefined) {
            throw ObjectError.of(
                "METHOD_INVALID",
                `call of '${object.name}.${name}' is invalid: missing '${field}'`,
            );
        }

        return input;
    }
}
