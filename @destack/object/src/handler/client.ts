import type { FamilyFailure } from "@destack/error";
import { BuildManifest } from "@destack/package/manifest";
import { HANDLER_KIND } from "../declare/description.ts";
import { ObjectError } from "../error/error.ts";
import { AccessContext, Caller, principal, Decision } from "@destack/access";
import { BranchEntry } from "../branch/entry.ts";
import {
    DatabaseError,
    type DatabaseReason,
    type JsonCondition,
    type RelationalQueryBuilder,
    type Row,
    Table,
    TABLE,
} from "@destack/db";
import type { EventKeyFields } from "@destack/event";
import { type JsonValue, schema, Uuid } from "@destack/schema";

import type { ServerContext } from "../workload/workload.ts";
import { type ObjectReference, ObjectTypeReference, Subject } from "@destack/sync";
import type { graph } from "@destack/package";
import type { MethodCall, MethodHandler } from "../method/call.ts";
import { METHOD_PHASES, type MethodPhase } from "../method/method.ts";
import type { ReadColumns } from "../method/reader.ts";
import type { ObjectType } from "../object/object.ts";
import { textChunkTable } from "../text/table.ts";
import type { EventView } from "../query/event.ts";
import {
    CallRecord,
    CreationRecord,
    type EventRequest,
    Answer,
    type ObjectHandlerRequest,
    ObjectHandlerResult,
    type StoreRequest,
} from "./record.ts";

/** A mutation's call whose handler runs in the isolate, with the behaviour a handle phase wraps. */
export interface ObjectHandlerSession {
    /** The client that runs the handler. */
    readonly client: ObjectHandlerClient;
    /** The call. */
    readonly context: MethodCall;
    /** Run the behaviour the handler wraps, absent outside a handle phase. */
    readonly next?: (context?: MethodCall) => Promise<unknown>;
    /** The race a request of the session lost, returned with the handler's failure. */
    lost?: FamilyFailure<DatabaseReason>;
}

/** The phases an isolate runs: all but confirm and cancel, which run where the settlement is. */
const ISOLATED_PHASES: readonly MethodPhase[] = METHOD_PHASES.filter(
    (phase) => phase !== "confirm" && phase !== "cancel",
);

/** An installation's object handlers, run in its isolate and answered in their sessions. */
export class ObjectHandlerClient {
    /** The server context of the installation the isolate runs as. */
    readonly server: ServerContext;
    /** The declarations of the installation's followed build, its object types among them. */
    readonly declarations: readonly Pick<
        graph.Declaration,
        "symbol" | "kind" | "kindPackageId" | "description"
    >[];
    /** Send a request to run a handler to the isolate. */
    readonly #send: (request: ObjectHandlerRequest) => Promise<Answer>;
    /** The types the installation serves, whose rows its handlers read, by their SQL names. */
    readonly #types = new Map<string, ObjectType>();

    /** Run an installation's handlers in its isolate. */
    constructor(options: {
        /** The server context of the installation the isolate runs as. */
        readonly server: ServerContext;
        /** The declarations of the installation's followed build. */
        readonly declarations: readonly Pick<
            graph.Declaration,
            "symbol" | "kind" | "kindPackageId" | "description"
        >[];
        /** Send a request to run a handler to the isolate. */
        readonly send: (request: ObjectHandlerRequest) => Promise<Answer>;
    }) {
        this.server = options.server;
        this.declarations = options.declarations;
        this.#send = (request) => options.send(request);
    }

    /** The installation's principal, the subject of calls run as the installation. */
    get subject(): Subject {
        const { scope, installation } = this.server;

        return principal.installation.reference(scope, installation);
    }

    /** Serve a type as the installation, the phases its handler describes run in the isolate. */
    implement(type: ObjectType, host: ObjectHandlerHost): ObjectType {
        // let the handlers read the rows of every type the installation serves
        this.#types.set(type.table[TABLE].sqlName, type);

        // pass a type without a handler
        const key = ObjectTypeReference.key(type.typeReference);
        const handler = HANDLER_KIND.select(this.declarations).find(
            ({ description }) => ObjectTypeReference.key(description.type) === key,
        );
        if (handler === undefined) {
            return type;
        }

        // run each phase in the isolate
        const methods = Object.fromEntries(
            Object.entries(handler.description.phases).map(([name, phases]) => [
                name,
                this.#handler(type, name, phases, host),
            ]),
        );

        return type.implement({ methods });
    }

    /** Answer a handler's request in its session. */
    async answer(
        session: ObjectHandlerSession,
        asked: StoreRequest["request"],
    ): Promise<JsonValue> {
        // run a call as the handler's caller or as the installation, allowing the package's own methods
        const { context } = session;
        if (asked.kind === "call") {
            const caller =
                asked.as === "caller"
                    ? context.caller
                    : AccessContext.of(Caller.of(this.subject), context.now);
            const result = await context.runIsolated(
                caller,
                asked.call,
                asked.effect,
                BuildManifest.package(this.server.build.manifest).id,
            );

            return schema.json().parse(result ?? null);
        }
        // read the first row or the rows of a type the installation serves, or of their texts
        else if (asked.kind === "findFirst" || asked.kind === "findMany") {
            const { table, reader, within } = this.#rows(context, asked.table, asked.columns);
            const where =
                within === undefined || asked.where === undefined
                    ? (within ?? asked.where)
                    : { AND: [within, asked.where] };
            const query = {
                ...(where === undefined ? {} : { where }),
                ...(asked.orderBy === undefined ? {} : { orderBy: asked.orderBy }),
                ...(asked.limit === undefined ? {} : { limit: asked.limit }),
            };
            const encode = (record: Row) => Table.json(table, record);
            if (asked.kind === "findFirst") {
                const row = await reader.findFirst(query);

                return row === undefined ? null : encode(row);
            }

            return (await reader.findMany(query)).map(encode);
        }
        // compute rollups a type of the installation declares
        else if (asked.kind === "rollups") {
            return await context.rollups(this.#type(asked.table), asked.names, asked.ids);
        }
        // read events of a type the installation serves
        else if (asked.kind === "events") {
            return ObjectHandlerClient.#events(
                context.events(this.#type(asked.table).eventKind()),
                asked.read,
            );
        }
        // list the subjects with a permission on an object
        else if (asked.kind === "lookup") {
            const { permission, object, type, page } = asked.lookup;
            const subjects = await context.lookup(permission, object, { type, page });

            return subjects.map((subject) => Subject.parse(subject));
        }
        // list the principals in a subject set
        else if (asked.kind === "expand") {
            const { set, page } = asked.expand;
            const principals = await context.expand(set, page);

            return principals.map((subject) => Subject.parse(subject));
        }
        // rehearse calls over rows
        else if (asked.kind === "rehearse") {
            return schema.json().parse(await context.rehearse(asked.over, asked.calls));
        }
        // decide a permission of the handler's caller
        else if (asked.kind === "check") {
            return Decision.parse(await context.check(asked.permission, asked.object));
        }
        // list the objects the handler's caller has a permission on
        else if (asked.kind === "filter") {
            const type = this.#type(asked.table);
            const where = { id: { in: asked.ids } };
            const records = await context.read<Table>(type.table).findMany({ where });
            const permitted = await context.filter(
                type,
                type.permission(asked.permission),
                records,
            );

            return permitted.map((record) => schema.string().parse(record["id"]));
        }
        // require a permission of the handler's caller
        else if (asked.kind === "require") {
            await context.require(asked.permission, asked.object);

            return null;
        }
        // update the handler's target as the store does
        else if (asked.kind === "update" && context.isTargeted()) {
            const { table } = context.object;

            return Table.json(table, await context.update(Table.parse(table, asked.changes)));
        }
        // remove the handler's target
        else if (asked.kind === "remove" && context.isTargeted()) {
            await context.remove();

            return null;
        }
        // refuse a change to a call without a target
        else if (asked.kind === "update" || asked.kind === "remove") {
            throw new TypeError(`'${context.object.name}.${context.name}' has no target`);
        }
        // take the transaction's next position
        else if (asked.kind === "position") {
            return context.takePosition();
        }
        // run the behaviour a handle phase wraps with the handler's input
        else if (session.next !== undefined) {
            return ObjectHandlerResult.encode(
                context,
                await session.next(context.with({ input: asked.input })),
            );
        }
        // refuse it outside a handle phase
        else {
            throw new TypeError(
                `'${context.object.name}.${context.name}' can only wrap a call in a handle phase`,
            );
        }
    }

    /** Answer a handler's read of events as JSON. */
    static async #events(
        view: EventView<EventKeyFields, JsonValue>,
        read: EventRequest,
    ): Promise<JsonValue> {
        // read a page, with its cursor where one follows
        if (read.verb === "query") {
            const { events, cursor } = await view.query(read.filter, read.page);

            return schema.json().parse({ events, ...(cursor === undefined ? {} : { cursor }) });
        }
        // read one event, null when absent
        else if (read.verb === "get") {
            const event = await view.get(read);

            return event === undefined ? null : schema.json().parse(event);
        }
        // read the events appended after a sequence
        else if (read.verb === "changes") {
            const { events, sequence } = await view.changes(read.filter, read.after, read.limit);

            return schema.json().parse({ events, sequence });
        }
        // read the events appended in a log range
        else if (read.verb === "range") {
            return schema.json().parse(await view.range(read.filter, read.after, read.through));
        }

        return schema.json().parse(await view.series(read.filter, read.series));
    }

    /** Read the rows of a type the installation serves, or the chunks of these types' texts. */
    #rows(
        context: MethodCall,
        name: string,
        columns: ReadColumns,
    ): {
        readonly table: Table;
        readonly reader: Pick<RelationalQueryBuilder<Table, Row>, "findFirst" | "findMany">;
        readonly within?: JsonCondition;
    } {
        // read the chunks of the types' objects alone
        if (name === textChunkTable[TABLE].sqlName && columns === "logged") {
            const owners = [...this.#types.values()].map((type) => ({
                parent: { packageId: type.typeReference.packageId, type: type.name },
            }));

            return {
                table: textChunkTable,
                reader: context.read<Table>(textChunkTable),
                within: { OR: owners },
            };
        }

        // read a type as the package
        const type = this.#type(name);
        const reader = columns === "all" ? context.reveal(type) : context.read<Table>(type.table);

        return { table: type.table, reader };
    }

    /** Find a type the installation serves by its table, refusing any other. */
    #type(name: string): ObjectType {
        const type = this.#types.get(name);
        if (type === undefined) {
            throw ObjectError.of(
                "TABLE_DENIED",
                `table '${name}' is forbidden: handlers can only read tables of their installation's types`,
            );
        }

        return type;
    }

    /** Build a method's handler running its listed phases in the isolate. */
    #handler(
        type: ObjectType,
        name: string,
        phases: readonly string[],
        host: ObjectHandlerHost,
    ): MethodHandler {
        // refuse a phase the isolate does not run
        const unknown = phases.find((phase) => !ISOLATED_PHASES.some((each) => each === phase));
        if (unknown !== undefined) {
            throw new TypeError(
                `'${type.name}.${name}' has phase '${unknown}', which an isolate cannot run`,
            );
        }

        // send each listed phase to the isolate
        const listed = new Set(phases);
        const run = (
            context: MethodCall,
            phase: ObjectHandlerRequest["phase"],
            next?: ObjectHandlerSession["next"],
        ) =>
            this.#run(
                { client: this, context, ...(next === undefined ? {} : { next }) },
                phase,
                host,
            );

        return {
            ...(listed.has("authorize")
                ? {
                      authorize: async (context: MethodCall) => {
                          await run(context, { name: "authorize" });
                      },
                  }
                : {}),
            ...(listed.has("relate")
                ? {
                      relate: async (context: MethodCall, object: ObjectReference) =>
                          CreationRecord.parse(await run(context, { name: "relate", object })),
                  }
                : {}),
            ...(listed.has("expand")
                ? {
                      expand: async (context: MethodCall) =>
                          schema.array(BranchEntry).parse(await run(context, { name: "expand" })),
                  }
                : {}),
            ...(listed.has("prepare")
                ? { prepare: (context: MethodCall) => run(context, { name: "prepare" }) }
                : {}),
            ...(listed.has("handle")
                ? {
                      handle: async (context, next) =>
                          ObjectHandlerResult.decode(
                              context,
                              await run(context, { name: "handle" }, async (changed) => {
                                  // refuse streaming methods in an isolate
                                  const answer = next(changed);
                                  if (!(answer instanceof Promise)) {
                                      throw new TypeError(
                                          `'${type.name}.${name}' cannot stream from an isolate`,
                                      );
                                  }

                                  return answer;
                              }),
                          ),
                  }
                : {}),
        };
    }

    /** Run one phase of a call in the isolate, answering its requests in a session meanwhile. */
    async #run(
        session: ObjectHandlerSession,
        phase: ObjectHandlerRequest["phase"],
        host: ObjectHandlerHost,
    ): Promise<JsonValue> {
        // open the session while the handler runs
        const run = Uuid.v4(this.server.environment.random);
        host.sessions.set(run, session);
        try {
            const call = CallRecord.of(session.context);
            const answer = await this.#send({ run, call, phase });

            // fail with the race a request lost, else with the handler's failure
            if ("error" in answer && session.lost !== undefined) {
                throw session.lost;
            }

            return Answer.result(answer);
        } finally {
            host.sessions.delete(run);
        }
    }
}

/** The sessions of a store's handlers, open while an update replaces their client. */
export class ObjectHandlerHost {
    /** The sessions of the handlers running now, by their tokens. */
    readonly sessions = new Map<string, ObjectHandlerSession>();

    /** Answer a request that a handler of an installation sends in its session. */
    answer(subject: Subject, { run, request }: StoreRequest): Promise<Answer> {
        return Answer.of(async () => {
            // require an open session of the installation
            const session = this.sessions.get(run);
            if (session === undefined || !Subject.same(session.client.subject, subject)) {
                throw ObjectError.of("HANDLER_SESSION_NOT_FOUND", "handler session not found");
            }

            // pass a lost race, which the mutation runs again once the handler fails with it
            try {
                return await session.client.answer(session, request);
            } catch (error) {
                if (DatabaseError.is(error, "UPDATE_CONFLICT")) {
                    session.lost = error;
                }
                throw error;
            }
        });
    }
}
