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
import { Subscription } from "./query.ts";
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
}

/** The transports of links. */
export const ObjectTransport = {
    /** Reach a package's procedures over HTTP. */
    http(
        target: ClientTarget<ProcedureRouter>,
        options: ClientOptions,
        environment: Environment,
    ): ObjectTransport {
        // build the HTTP procedure caller on first call
        let call: ReturnType<typeof procedureCall> | undefined;
        const procedure = () => (call ??= procedureCall(target, options, environment));
        const writerId = RequestId.create(environment);

        return {
            connection: new Observable<ObjectConnectionState>(ObjectConnectionState.online),
            change: (object, name, input) => {
                // name the request for the home to deduplicate, or the writer of an ephemeral object
                const named =
                    object.storage === "ephemeral"
                        ? { writerId }
                        : { [REQUEST_FIELD]: RequestId.create(environment) };

                // refuse a call without its scope
                object.readScope(name, input);

                return procedure()([object.key, name], { ...named, ...input });
            },
            ask: (object, name, input, asked) => {
                // refuse a call without its scope
                object.readScope(name, input);

                return procedure()([object.key, name], input, asked);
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
        };
    },
};

/** A package's methods over a transport. */
export class ObjectLink implements ObjectSource {
    /** A link reads once, so each read shows one moment. */
    readonly clock = undefined;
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

    /** Read a query's objects once over the type's list. */
    rows(
        object: ObjectType,
        query: Omit<ObjectQueryInput, "object" | "package">,
    ): Subscription<readonly FindResult[]> {
        return ObjectLink.#once(object, () => this.find(object, query));
    }

    /** Read an aggregate query's groups once over the type's list. */
    results(
        object: ObjectType,
        query: Omit<ObjectQueryInput, "object" | "package">,
    ): Subscription<readonly sync.AggregateGroup[]> {
        return ObjectLink.#once(object, () => this.measure(object, query));
    }

    /** Refuse a check, which only a page's client follows. */
    check(object: ObjectType): never {
        throw ObjectError.of(
            "READ_INVALID",
            `check of '${object.name}' over a link is invalid: must use a page's client`,
        );
    }

    /** Refuse a read of permissions, which only a page's client follows. */
    permissions(object: ObjectType): never {
        throw ObjectError.of(
            "READ_INVALID",
            `permissions of '${object.name}' over a link are invalid: must use a page's client`,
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
    ): Promise<readonly FindResult[]> {
        // read each page, placing what it includes in each record
        const { columns: _columns, ...listed } = query;
        const found: FindResult[] = [];
        for await (const page of this.#pages(object, listed)) {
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
        // read through the list for several objects or relations
        const getter = Object.entries(object.methods).find(
            ([, method]) => method.kind === "get" && Method.isRouted(method),
        );
        const isPlain = query.with === undefined && query.extras === undefined;
        const [reference] = references;
        if (getter === undefined || !isPlain || reference === undefined || references.length > 1) {
            return await this.find(object, query);
        }

        // else ask the type's get
        const [name] = getter;
        const field = object.route.field;
        const scoped =
            field === undefined || reference.scope === undefined
                ? {}
                : { [field]: reference.scope };
        const record = await this.#transport.ask(object, name, { ...scoped, id: reference.id });

        return [
            mapValues<JsonObject, FindResult>(schema.jsonObject().parse(record), (value) => value),
        ];
    }

    /** Measure an aggregate's groups from the one page its list answers. */
    async measure(
        object: ObjectType,
        query: Omit<ObjectQueryInput, "object" | "package">,
    ): Promise<readonly sync.AggregateGroup[]> {
        const [page] = await Array.fromAsync(this.#pages(object, query));

        return schema.array(sync.AggregateGroup).parse(page?.groups ?? []);
    }

    /** Call a method that changes objects. */
    call(object: ObjectType, name: string, input: JsonObject): Submission<unknown> {
        const answered = this.#transport.change(object, name, input);

        return new Submission(answered, answered);
    }

    /** Call a method that reads or streams. */
    ask(
        object: ObjectType,
        name: string,
        input: JsonObject,
        options?: { readonly signal?: AbortSignal },
    ): Promise<unknown> {
        return this.#transport.ask(object, name, input, options);
    }

    /** Read a type's list pages in the query's scope, up to its limit. */
    async *#pages(
        object: ObjectType,
        query: Omit<ObjectQueryInput, "object" | "package">,
    ): AsyncGenerator<ArrivedPage> {
        // find the list method and its scope field
        const name = LIST_METHOD;
        const field = object.route.field;

        // route the list to the query's scope
        const { scope, ...asked } = query;
        const scoped = field === undefined || scope === undefined ? {} : { [field]: scope };

        // read pages until the last one or the limit
        const { limit = Infinity } = query;
        let read = 0;
        let cursor: string | null = null;
        do {
            const size = Math.min(MAX_PAGE_LIMIT, limit - read);
            const paged = cursor === null ? {} : { cursor };
            const input = schema.jsonObject().parse({ ...scoped, ...asked, limit: size, ...paged });
            const page = ARRIVED_PAGE.parse(await this.#transport.ask(object, name, input));
            yield page;
            read += page.items.length;
            cursor = page.cursor;
        } while (cursor !== null && read < limit);
    }

    /** Read a query once, refusing a watch. */
    static #once<Value>(object: ObjectType, read: () => Promise<Value>): Subscription<Value> {
        return {
            ready: Promise.resolve(),
            read,
            latest: () => undefined,
            listen: () => {
                throw ObjectError.of(
                    "READ_INVALID",
                    `watch of '${object.name}' is invalid: must use a replica`,
                );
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
}
