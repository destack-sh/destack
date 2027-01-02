import { Method } from "../method/method.ts";
import { AccessContext, Caller, principal, Decision } from "@destack/access";
import { BranchEntry } from "../branch/entry.ts";
import { RelationGraph } from "../query/query.ts";
import {
    Condition,
    Key,
    OrderBy,
    type Row,
    Scalar,
    TABLE,
    Table,
    RelationalQueryBuilder,
} from "@destack/db";
import { JsonValue, present, schema } from "@destack/schema";
import type { ServerContext, WorkloadImplementation } from "../workload/workload.ts";
import { Subject } from "@destack/sync";
import { MethodCall } from "../method/call.ts";
import type { Session } from "../method/reader.ts";
import { ObjectType } from "../object/object.ts";
import {
    type CallRecord,
    Answer,
    ObjectHandlerRequest,
    ObjectHandlerResult,
    RehearsedRow,
    type StoreRequest,
} from "./record.ts";
import { ObjectError } from "../error/index.ts";
import type { ObjectHandler } from "../declare/handler.ts";

/** An installation's object handlers, run in its isolate for its space's store. */
export class ObjectHandlerServer implements NonNullable<WorkloadImplementation["handler"]> {
    /** The types whose handlers the server runs. */
    readonly types: readonly ObjectType[];
    /** The relations between the types the handlers' calls may name. */
    readonly relations: RelationGraph;
    /** Send a handler's request to the store in its run's session. */
    readonly #session: (request: StoreRequest) => Promise<Answer>;
    /** The server context of the installation the sandbox runs as. */
    readonly #server: ServerContext;

    /** Run the handlers of the types packages route, calling the store through a session. */
    constructor(options: {
        /** The packages whose routed types' handlers the server runs. */
        readonly packages: readonly { readonly objects: Readonly<Record<string, unknown>> }[];
        /** The code of the packages' types. */
        readonly handlers: readonly ObjectHandler[];
        /** Send a handler's request to the store in its run's session. */
        readonly session: (request: StoreRequest) => Promise<Answer>;
        /** The server context of the installation the sandbox runs as. */
        readonly server: ServerContext;
    }) {
        // run the handlers of the routed types
        const routed = options.packages
            .flatMap((served) => Object.values(served.objects))
            .filter((type) => type instanceof ObjectType)
            .map(
                (type) => options.handlers.find(({ object }) => object.same(type))?.object ?? type,
            );
        this.types = routed.filter((type) => Object.keys(type.phases).length > 0);

        // answer calls to them and the types they refer to
        this.relations = new RelationGraph([...routed, ...ObjectType.dependencies(routed)]);
        this.#session = (request) => options.session(request);
        this.#server = options.server;
    }

    /** Answer a request to run a handler over HTTP. */
    async fetch(request: Request): Promise<Response> {
        const asked = ObjectHandlerRequest.parse(await request.json());

        return Response.json(await this.answer(asked));
    }

    /** Run a handler of a call its store sends, answering its result or its failure. */
    answer(request: ObjectHandlerRequest): Promise<Answer> {
        return Answer.of(async () => {
            // find the type's method and the code of the phase
            const { call: record, phase, run } = request;
            const call = this.#call(record, run);
            const code = call.method.phases;

            // authorize the call
            if (phase.name === "authorize" && code?.authorize !== undefined) {
                await code.authorize(call);

                return null;
            }
            // derive a creation's first relationships
            else if (phase.name === "relate" && code?.relate !== undefined) {
                return schema.json().parse(await code.relate(call, phase.object));
            }
            // list the calls the mutation runs first
            else if (phase.name === "expand" && code?.expand !== undefined) {
                return schema.json().parse(await code.expand(call));
            }
            // do the external work before the transaction
            else if (phase.name === "prepare" && code?.prepare !== undefined) {
                return schema.json().parse(await code.prepare(Method.requireKeyed(call)));
            }
            // change rows, the wrapped behaviour run at the store
            else if (phase.name === "handle" && code?.handle !== undefined) {
                const next = async (changed: MethodCall = call) =>
                    ObjectHandlerResult.decode(
                        call,
                        await this.#request(run, { kind: "next", input: changed.input }),
                    );

                // run the code of the method
                const { handle } = code;

                return ObjectHandlerResult.encode(
                    call,
                    await call.attempt(async () => handle(call, next)),
                );
            }
            // refuse a phase the type does not implement
            else {
                throw new TypeError(
                    `'${call.object.name}.${call.name}' does not have a handler for phase '${phase.name}'`,
                );
            }
        });
    }

    /** Rebuild a recorded call in the isolate, its calls and reads sent to the store. */
    #call(record: CallRecord, run: string): MethodCall {
        // find the type and its method
        const object = ObjectType.find(this.types, record);
        if (object === undefined) {
            throw new TypeError(
                `this sandbox does not run handlers of '${record.type.packageId}/${record.type.type}'`,
            );
        }
        const method = object.method(record.method);

        // rebuild the call, reading and running further calls in the run's session
        const context: MethodCall = new MethodCall({
            object,
            name: record.method,
            method,
            scope: record.scope,
            chain: record.chain,
            input: record.input,
            id: record.id,
            target:
                record.target === undefined ? undefined : Table.parse(object.table, record.target),
            caller: AccessContext.of(record.caller, record.now),
            location: {
                kind: "sandbox",
                session: this.#open(run),
                server: this.#server,
                ...(record.base === undefined ? {} : { base: record.base }),
            },
            relations: this.relations,
            replicas: [],
            ...(record.requestId === undefined ? {} : { requestId: record.requestId }),
            prepared:
                record.prepared === undefined
                    ? undefined
                    : present(
                          method.prepared,
                          `the prepared work of ${object.name}.${record.method}`,
                      ).parse(record.prepared),
            ...(record.idempotencyKey === undefined
                ? {}
                : { idempotencyKey: record.idempotencyKey }),
            ...(record.expansion === undefined ? {} : { expansion: record.expansion }),
            run: (entry, caller, effect) =>
                this.#request(run, {
                    kind: "call",
                    as: this.#as(record, caller),
                    call: entry,
                    effect,
                }),
        });

        return context;
    }

    /** Query a table in a run, decoding its rows as the store answers them. */
    #query<Definition extends Table, Read>(
        run: string,
        table: Definition,
        columns: "logged" | "all",
        decode: (row: JsonValue) => Row,
    ): RelationalQueryBuilder<Definition, Read> {
        // ask the store for the rows of a query
        const ask = async (
            kind: "findFirst" | "findMany",
            query: {
                readonly where?: unknown;
                readonly orderBy?: unknown;
                readonly limit?: number;
            },
        ) =>
            this.#request(run, {
                kind,
                table: table[TABLE].sqlName,
                ...(query.where === undefined
                    ? {}
                    : { where: Condition.schema.parse(query.where) }),
                ...(query.orderBy === undefined
                    ? {}
                    : { orderBy: OrderBy.schema.parse(query.orderBy) }),
                ...(query.limit === undefined ? {} : { limit: query.limit }),
                columns,
            });

        return new RelationalQueryBuilder(
            table,
            async (query) =>
                schema
                    .array(schema.json())
                    .parse(await ask("findMany", query))
                    .map((row) => decode(row)),
            async (key) => {
                const row = schema
                    .json()
                    .nullable()
                    .parse(await ask("findFirst", { where: Key.where(table, key) }));

                return row === null ? null : decode(row);
            },
        );
    }

    /** Open the store in a run's session: its reads, decisions and positions. */
    #open(run: string): Session {
        return {
            read: (table) =>
                this.#query(run, table, "logged", (row) =>
                    Table.parse(table, JsonValue.object(row)),
                ),
            reveal: (table) =>
                this.#query(run, table, "all", (row) =>
                    Table.complete(table, Table.parse(table, JsonValue.object(row))),
                ),
            rollups: async (table, names, ids) =>
                schema.array(schema.record(schema.string(), Scalar)).parse(
                    await this.#request(run, {
                        kind: "rollups",
                        table: table[TABLE].sqlName,
                        names: [...names],
                        ids: [...ids],
                    }),
                ),
            events: (table, read) =>
                this.#request(run, { kind: "events", table: table[TABLE].sqlName, read }),
            check: async (permission, object) =>
                Decision.parse(await this.#request(run, { kind: "check", permission, object })),
            filter: async (table, permission, ids) =>
                schema.array(schema.string()).parse(
                    await this.#request(run, {
                        kind: "filter",
                        table: table[TABLE].sqlName,
                        permission,
                        ids: [...ids],
                    }),
                ),
            require: async (permission, object) => {
                await this.#request(run, { kind: "require", permission, object });
            },
            rehearse: async (over, calls) =>
                schema.array(RehearsedRow).parse(
                    await this.#request(run, {
                        kind: "rehearse",
                        over: [...over],
                        calls: schema.array(BranchEntry).parse(calls),
                    }),
                ),
            lookup: async (lookup) =>
                schema.array(Subject).parse(await this.#request(run, { kind: "lookup", lookup })),
            expand: async (expand) =>
                schema.array(Subject).parse(await this.#request(run, { kind: "expand", expand })),
            update: async (changes) =>
                JsonValue.object(await this.#request(run, { kind: "update", changes })),
            remove: async () => {
                await this.#request(run, { kind: "remove" });
            },
            takePosition: async () =>
                schema
                    .number()
                    .int()
                    .parse(await this.#request(run, { kind: "position" })),
        };
    }

    /** Read whom a handler's call runs as: the handler's caller, or its installation. */
    #as(record: CallRecord, caller: AccessContext): "caller" | "installation" {
        // run as the handler's caller
        const server = this.#server;
        if (Caller.key(caller) === Caller.key(record.caller)) {
            return "caller";
        }
        // run as the installation
        else if (
            caller.subject !== undefined &&
            principal.installation.is(caller.subject) &&
            caller.subject.id === server.installation &&
            caller.subject.scope === server.scope
        ) {
            return "installation";
        }
        // refuse any other caller
        else {
            throw ObjectError.of(
                "HANDLER_CALLER_DENIED",
                "caller is forbidden: a handler must call as its call's caller or as its installation",
            );
        }
    }

    /** Send a request to the store in a run's session, throwing its failure. */
    async #request(run: string, request: StoreRequest["request"]): Promise<JsonValue> {
        return Answer.result(await this.#session({ run, request }));
    }
}
