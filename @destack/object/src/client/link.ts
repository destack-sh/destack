import type { Environment } from "@destack/environment";
import { type JsonObject, JsonValue, mapValues, present, schema } from "@destack/schema";
import * as sync from "@destack/sync";
import { RequestId } from "@destack/sync";
import { ObjectError } from "../error/error.ts";
import { Method } from "../method/method.ts";
import { ListPage, MAX_PAGE_LIMIT } from "../method/page.ts";
import type { ObjectType } from "../object/object.ts";
import type { ProcedureRouter } from "../procedure/index.ts";
import type { FindResult } from "../query/item.ts";
import { ListFields, type ObjectQueryInput } from "../replica/replica.ts";
import { Submission } from "./submission.ts";
import type { ObjectSource } from "./collection.ts";
import {
    type ClientOptions,
    type ClientTarget,
    procedureCall,
    type ProcedureCall,
} from "./package.ts";
import { Subscription, type SubscribeOptions } from "./query.ts";
import { Observable } from "./observable.ts";
import { ObjectConnectionState } from "../replica/remote.ts";

/** The field naming a change's request, which its home deduplicates retries by. */
const REQUEST_FIELD = "requestId";

/** A page of a list method as it arrives over HTTP: its rows, its cursor and what it includes. */
const ARRIVED_PAGE = ListPage.schema(schema.jsonObject()).extend(ListFields);

/** A list page as it arrives over HTTP. */
type ArrivedPage = schema.Infer<typeof ARRIVED_PAGE>;

/** A package's procedures over HTTP, read once through each type's list and get, and called. */
export class ObjectLink implements ObjectSource {
    /** Online: each read is whole once the endpoint answers it. */
    readonly connection = new Observable<ObjectConnectionState>(ObjectConnectionState.online);
    /** Call a procedure at the endpoint. */
    readonly #procedure: ProcedureCall;
    /** Name each change's request. */
    readonly #environment: Environment;
    /** The writer this link's ephemeral objects are keyed by. */
    readonly #writerId: string;

    /** Link a package's procedures at an endpoint. */
    constructor(
        target: ClientTarget<ProcedureRouter>,
        options: ClientOptions,
        environment: Environment,
    ) {
        this.#procedure = procedureCall(target, options, environment);
        this.#environment = environment;
        this.#writerId = RequestId.create(environment);
    }

    /** Follow a query's objects live over the type's watch stream. */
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

    /** Follow an aggregate query's groups live over the type's watch stream. */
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
            `upload of '${object.name}' over HTTP is invalid: must use a page's client`,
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
        const record = await this.#procedure([object.key, name], input);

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

    /** Call a method as one request, naming the request, or for an ephemeral object the writer. */
    call(object: ObjectType, name: string, input: JsonObject): Submission<unknown> {
        // name the request for the home to deduplicate, or the writer of an ephemeral object
        const named =
            object.storage === "ephemeral"
                ? { writerId: this.#writerId }
                : { [REQUEST_FIELD]: RequestId.create(this.#environment) };
        const scoped = ObjectLink.#scoped(object, name, input);
        const answered = this.#procedure([object.key, name], { ...named, ...scoped });

        return new Submission(answered, answered);
    }

    /** Call a method that reads or streams. */
    ask(
        object: ObjectType,
        name: string,
        input: JsonObject,
        options?: { readonly signal?: AbortSignal },
    ): Promise<unknown> {
        return this.#procedure(
            [object.key, name],
            ObjectLink.#scoped(object, name, input),
            options,
        );
    }

    /** Read a type's list pages in a scope, up to the query's limit. */
    async *#pages(
        object: ObjectType,
        query: Omit<ObjectQueryInput, "object" | "package">,
        scope: string | undefined,
    ): AsyncGenerator<ArrivedPage> {
        // find the type's list method and the field it takes the scope in, refusing a read naming none
        const name = ObjectLink.#list(object);
        const field = object.route.field;
        if (field !== undefined && scope === undefined) {
            throw ObjectError.of(
                "READ_INVALID",
                `read of '${object.name}' over HTTP is invalid: missing scope`,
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
            const page = ARRIVED_PAGE.parse(await this.#procedure([object.key, name], input));
            yield page;
            read += page.items.length;
            cursor = page.cursor;
        } while (cursor !== null && read < limit);
    }

    /** Stream a query's pages over the type's $watch procedure until aborted. */
    #watch<Value>(
        object: ObjectType,
        query: Omit<ObjectQueryInput, "object" | "package">,
        scope: string | undefined,
        shape: (page: ArrivedPage) => Value,
        read: () => Promise<Value>,
    ): Subscription<Value> {
        // build the scoped watch input once, requiring a routed list method
        ObjectLink.#list(object);
        const field = object.route.field;
        if (field !== undefined && scope === undefined) {
            throw ObjectError.of(
                "READ_INVALID",
                `read of '${object.name}' over HTTP is invalid: missing scope`,
            );
        }
        const scoped = field === undefined ? {} : { [field]: scope };
        const { columns: _columns, scopes: _scopes, ...listed } = query;
        const input = schema.jsonObject().parse({ ...scoped, ...listed });
        const procedure = this.#procedure;

        return {
            ready: Promise.resolve(),
            read,
            async *watch(signal) {
                // open the SSE stream and abort it on early exit
                const watching = new AbortController();
                const stop = AbortSignal.any([signal, watching.signal]);
                const stream = await procedure([object.key, "$watch"], input, { signal: stop });
                if (!isAsyncIterable(stream)) {
                    throw new TypeError(`'${object.name}.$watch' did not return an async iterable`);
                }
                let sequence = 0;
                try {
                    for await (const raw of stream) {
                        if (signal.aborted) {
                            return;
                        }
                        const page = ARRIVED_PAGE.parse(raw);
                        yield {
                            value: shape(page),
                            position: { log: "", epoch: "", sequence: ++sequence },
                        };
                    }
                } finally {
                    watching.abort();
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

    /** Find the name of a type's list method, refusing a type without one. */
    static #list(object: ObjectType): string {
        const found = Object.entries(object.methods).find(
            ([, method]) => method.kind === "list" && Method.isRouted(method),
        );
        if (found === undefined) {
            throw ObjectError.of(
                "LIST_METHOD_NOT_FOUND",
                `list method of '${object.name}' not found`,
            );
        }

        return found[0];
    }

    /** Read a call's input, refusing one naming no scope, which nothing fills in over HTTP. */
    static #scoped(object: ObjectType, name: string, input: JsonObject): JsonObject {
        const field = object.route.field;
        if (field !== undefined && input[field] === undefined) {
            throw ObjectError.of(
                "METHOD_INVALID",
                `call of '${object.name}.${name}' over HTTP is invalid: missing '${field}'`,
            );
        }

        return input;
    }
}

/** Decide whether a value is an async iterable. */
function isAsyncIterable(value: unknown): value is AsyncIterable<unknown> {
    return typeof value === "object" && value !== null && Symbol.asyncIterator in value;
}
