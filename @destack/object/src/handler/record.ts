import { Caller, PermissionReference } from "@destack/access";
import { SERIES_FOLDS } from "@destack/event";
import { BranchEntry } from "../branch/entry.ts";
import { Condition, OrderBy, Row, Table, LogPosition } from "@destack/db";
import { schema, type JsonValue } from "@destack/schema";

import * as sync from "@destack/sync";
import { ObjectReference, ObjectTypeReference, Subject } from "@destack/sync";
import { Failure } from "@destack/error";
import type { MethodCall } from "../method/call.ts";
import { CallEffect } from "../method/site.ts";

/** A JSON object, such as a call's input or a row's columns. */
const JsonObject = schema.jsonObject();

/** A listing's page in process: its rows beside its cursor and inclusions. */
const Page = schema.looseObject({ items: schema.array(Row) });

/** A listing's page as JSON. */
const EncodedPage = schema.looseObject({ items: schema.array(JsonObject) });

/** The query of a handler's read of a table's rows. */
const FIND = {
    /** The table's SQL name. */
    table: schema.string().min(1),
    /** The condition. */
    where: Condition.schema.exactOptional(),
    /** How the rows sort, completed by their key. */
    orderBy: OrderBy.schema.exactOptional(),
    /** The most rows read. */
    limit: schema.number().int().min(0).exactOptional(),
    /** The columns read: the logged ones, or all of a type of the handler's package. */
    columns: schema.enum(["logged", "all"]),
};

/** A row a rehearsal writes or leaves changed, its columns as JSON. */
export const RehearsedRow = schema.object({
    /** The SQL name of the row's table. */
    table: schema.string().min(1),
    /** The row's key columns. */
    key: JsonObject,
    /** The row after, null when removed. */
    after: JsonObject.nullable(),
    /** The row before, null when created. */
    before: JsonObject.nullable(),
});

/** A created object's first relationships and a new scope's owner. */
export const CreationRecord = schema.object({
    /** The relationships the object starts with. */
    relationships: schema
        .array(schema.object({ relation: schema.string(), subject: Subject }))
        .exactOptional(),
    /** The subject of a new scope's owner role. */
    owner: Subject.exactOptional(),
});

/** The schema of a call as a sandbox runs its handler. */
const callRecord = schema.object({
    /** The object type. */
    type: ObjectTypeReference,
    /** The method's name. */
    method: schema.string().min(1),
    /** The scope containing the object. */
    scope: schema.string().min(1),
    /** The scope and the scopes containing it, nearest first. */
    chain: schema.array(schema.string().min(1)),
    /** The method's input fields. */
    input: JsonObject,
    /** The target's or created object's identifier. */
    id: schema.string().min(1).exactOptional(),
    /** The target at the start of the call, its columns as JSON. */
    target: JsonObject.exactOptional(),
    /** The caller. */
    caller: Caller.schema,
    /** The time of the call in UTC epoch milliseconds. */
    now: schema.number(),
    /** The request a durable mutation replays under. */
    requestId: schema.string().min(1).exactOptional(),
    /** The value the prepare phase produced, as JSON. */
    prepared: schema.json().exactOptional(),
    /** The idempotency key of the call's external work. */
    idempotencyKey: schema.string().min(1).exactOptional(),
    /** The calls the method's expansion ran before it in its mutation. */
    expansion: schema.array(BranchEntry).exactOptional(),
    /** The log position the call's mutation started at, absent for a query. */
    base: LogPosition.exactOptional(),
});
/** A call as a sandbox runs its handler: its type, method, scope, input, target and caller. */
export type CallRecord = schema.Infer<typeof callRecord>;

/** A call as a sandbox runs its handler: its type, method, scope, input, target and caller. */
export const CallRecord = Object.assign(callRecord, {
    /** Record a call for its isolate. */
    of(context: MethodCall): CallRecord {
        // read the call's fields, and the start of a served mutation
        const { object, target, prepared, id, requestId, idempotencyKey, expansion } = context;
        const base = context.started;
        const { subject, actors, groups, contacts, grants, permissions } = context.caller;

        return {
            type: object.typeReference,
            method: context.name,
            scope: context.scope,
            chain: [...context.chain],
            input: JsonObject.parse(context.input),
            ...(id === undefined ? {} : { id }),
            ...(target === undefined ? {} : { target: Table.json(object.table, target) }),
            caller: Caller.schema.parse(
                schema.defined({ subject, actors, groups, contacts, grants, permissions }),
            ),
            now: context.now,
            ...(requestId === undefined ? {} : { requestId }),
            ...(prepared === undefined ? {} : { prepared: schema.json().parse(prepared) }),
            ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
            ...(expansion === undefined
                ? {}
                : { expansion: schema.array(BranchEntry).parse(expansion) }),
            ...(base === undefined ? {} : { base }),
        };
    },
});

/** A store's request to an installation's sandbox to run one handler of a call. */
export const ObjectHandlerRequest = schema.object({
    /** The run of the handler, which its requests to the store present. */
    run: schema.string().min(1),
    /** The call the handler runs for. */
    call: CallRecord,
    /** The phase the handler runs, with the phase's arguments. */
    phase: schema.discriminatedUnion("name", [
        schema.object({ name: schema.literal("authorize") }),
        schema.object({ name: schema.literal("relate"), object: ObjectReference }),
        schema.object({ name: schema.literal("expand") }),
        schema.object({ name: schema.literal("prepare") }),
        schema.object({ name: schema.literal("handle") }),
    ]),
});
/** A store's request to an installation's sandbox to run one handler of a call. */
export type ObjectHandlerRequest = schema.Infer<typeof ObjectHandlerRequest>;

/** The schema of an answer to a request. */
const answerSchema = schema.union([
    schema.object({
        /** The result as JSON, null for none. */
        result: schema.json(),
    }),
    schema.object({
        /** The failure. */
        error: Failure,
        /** The stack the failure was thrown at, the cause of the asking side's error. */
        stack: schema.string().exactOptional(),
    }),
]);
/** The answer to a request: its result as JSON, or its failure. */
export type Answer = schema.Infer<typeof answerSchema>;

/** The answer to a request: its result as JSON, or its failure. */
export const Answer = Object.assign(answerSchema, {
    /** Answer what a request runs: its result, or what it threw. */
    async of(run: () => Promise<JsonValue>): Promise<Answer> {
        try {
            return { result: await run() };
        } catch (error) {
            // answer with the stack the handler failed at
            const origin = Failure.causes(error).at(-1);
            const stack = origin instanceof Error ? origin.stack : undefined;

            return { error: Failure.of(error), ...(stack === undefined ? {} : { stack }) };
        }
    },

    /** Read an answer's result, throwing its failure as the call error it was. */
    result(answer: Answer): JsonValue {
        // throw the failure, caused by an error at the answering side's stack
        if ("error" in answer) {
            const { stack } = answer;
            const cause = Object.assign(
                new Error(answer.error.message),
                stack === undefined ? {} : { stack },
            );
            throw Failure.error(answer.error, { cause });
        }

        return answer.result;
    },
});

/** The events of some scopes a read selects: the scopes, and a condition over their keys. */
const EventFilterRecord = schema.object({
    /** The scopes, at least one. */
    scopes: schema.tuple([schema.string().min(1)]).rest(schema.string().min(1)),
    /** The condition over `id`, `time` and the keys. */
    where: Condition.schema.exactOptional(),
});

/** A read of an event type of the package, as a handler sends it to its store. */
export const EventRequest = schema.discriminatedUnion("verb", [
    schema.object({
        /** Read a page of events in time order. */
        verb: schema.literal("query"),
        /** The selected events. */
        filter: EventFilterRecord,
        /** Where the page starts and ends, and its order. */
        page: schema.object({
            /** The previous page's last event. */
            after: schema
                .object({ time: schema.number(), id: schema.string().min(1) })
                .exactOptional(),
            /** The most events read. */
            limit: schema.number().int().min(1).exactOptional(),
            /** The order in time. */
            order: schema.enum(["ascending", "descending"]).exactOptional(),
        }),
    }),
    schema.object({
        /** Read one event by its identity. */
        verb: schema.literal("get"),
        /** The scopes the event may be in. */
        scopes: schema.tuple([schema.string().min(1)]).rest(schema.string().min(1)),
        /** The event's identity. */
        id: schema.string().min(1),
    }),
    schema.object({
        /** Read the events appended after a log sequence, in the order they were committed. */
        verb: schema.literal("changes"),
        /** The selected events. */
        filter: EventFilterRecord,
        /** The log sequence the read starts after. */
        after: schema.number().int().min(0),
        /** The most log entries read. */
        limit: schema.number().int().min(1).exactOptional(),
    }),
    schema.object({
        /** Read the events appended after a log sequence through another, as one page. */
        verb: schema.literal("range"),
        /** The selected events. */
        filter: EventFilterRecord,
        /** The log sequence the read starts after. */
        after: schema.number().int().min(0),
        /** The log sequence the read ends at. */
        through: schema.number().int().min(0),
    }),
    schema.object({
        /** Fold events into a series per group of key values. */
        verb: schema.literal("series"),
        /** The folded events. */
        filter: EventFilterRecord,
        /** The measured key, fold, grouping keys and step. */
        series: schema.object({
            /** The key folded. */
            measure: schema.string().min(1).exactOptional(),
            /** The fold. */
            fold: schema.enum(SERIES_FOLDS),
            /** The keys whose values each get a separate series. */
            group: schema.array(schema.string().min(1)).exactOptional(),
            /** The width of each step, in milliseconds. */
            step: schema.number().exactOptional(),
        }),
    }),
]);
/** A read of an event type of the package, as a handler sends it to its store. */
export type EventRequest = schema.Infer<typeof EventRequest>;

/** A folded series as JSON: its group's values and its steps. */
export const SeriesRecord = schema.object({
    /** The value of each grouping key. */
    group: schema.record(
        schema.string(),
        schema.union([schema.string(), schema.number(), schema.null()]),
    ),
    /** The steps with events. */
    steps: schema.array(
        schema.object({
            /** The step's start, in Unix microseconds. */
            start: schema.number(),
            /** The folded value. */
            value: schema.number(),
            /** The events folded. */
            events: schema.number().int(),
        }),
    ),
});

/** A page of the subjects of a type with a permission on an object, as a handler asks for it. */
export const LookupRequest = schema.object({
    /** The permission. */
    permission: PermissionReference,
    /** The object. */
    object: ObjectReference,
    /** The type of the subjects listed. */
    type: ObjectTypeReference,
    /** Where the page starts and how many subjects it lists. */
    page: schema.object({
        /** The key of the previous page's last subject. */
        after: schema.string().min(1).exactOptional(),
        /** The most subjects listed. */
        limit: schema.number().int().min(1),
    }),
});
/** A page of the subjects of a type with a permission on an object, as a handler asks for it. */
export type LookupRequest = schema.Infer<typeof LookupRequest>;

/** A page of the principals in a subject set, as a handler asks for it. */
export const ExpandRequest = schema.object({
    /** The subject set. */
    set: Subject,
    /** Where the page starts and how many principals it lists. */
    page: LookupRequest.shape.page,
});
/** A page of the principals in a subject set, as a handler asks for it. */
export type ExpandRequest = schema.Infer<typeof ExpandRequest>;

/** A handler's request to its store in its run. */
export const StoreRequest = schema.object({
    /** The run that asks, by its random identifier. */
    run: schema.string().min(1),
    /** What the handler asks of its store. */
    request: schema.discriminatedUnion("kind", [
        schema.object({
            /** Run a call in the mutation. */
            kind: schema.literal("call"),
            /** Who the call runs as: the handler's caller, or its installation. */
            as: schema.enum(["caller", "installation"]),
            /** The call. */
            call: sync.Call,
            /** What the call does. */
            effect: CallEffect,
        }),
        schema.object({
            /** Read the first row meeting a query, as the handler's package. */
            kind: schema.literal("findFirst"),
            ...FIND,
        }),
        schema.object({
            /** Read the rows meeting a query, as the handler's package. */
            kind: schema.literal("findMany"),
            ...FIND,
        }),
        schema.object({
            /** Compute declared rollups of objects of a type of the handler's package. */
            kind: schema.literal("rollups"),
            /** The type's table SQL name. */
            table: schema.string().min(1),
            /** The names of the type's rollups. */
            names: schema.array(schema.string().min(1)),
            /** The objects' identifiers. */
            ids: schema.array(schema.string().min(1)),
        }),
        schema.object({
            /** Read events of a type of the handler's package. */
            kind: schema.literal("events"),
            /** The event type's table SQL name. */
            table: schema.string().min(1),
            /** The read. */
            read: EventRequest,
        }),
        schema.object({
            /** Decide whether the handler's caller has a permission on an object. */
            kind: schema.literal("check"),
            /** The permission. */
            permission: PermissionReference,
            /** The object. */
            object: ObjectReference,
        }),
        schema.object({
            /** List which of some objects the handler's caller has a permission on. */
            kind: schema.literal("filter"),
            /** The type's table SQL name. */
            table: schema.string().min(1),
            /** The name of the type's permission. */
            permission: schema.string().min(1),
            /** The objects' identifiers. */
            ids: schema.array(schema.string().min(1)),
        }),
        schema.object({
            /** Require the handler's caller to have a permission on an object. */
            kind: schema.literal("require"),
            /** The permission. */
            permission: PermissionReference,
            /** The object. */
            object: ObjectReference,
        }),
        schema.object({
            /** Run calls as their authors over some rows and undo them. */
            kind: schema.literal("rehearse"),
            /** The rows written first. */
            over: schema.array(RehearsedRow),
            /** The calls run as their authors. */
            calls: schema.array(BranchEntry),
        }),
        schema.object({
            /** List a page of the subjects of a type with a permission on an object. */
            kind: schema.literal("lookup"),
            /** The lookup. */
            lookup: LookupRequest,
        }),
        schema.object({
            /** List a page of the principals in a subject set. */
            kind: schema.literal("expand"),
            /** The expansion. */
            expand: ExpandRequest,
        }),
        schema.object({
            /** Update the handler's target. */
            kind: schema.literal("update"),
            /** The changed columns. */
            changes: JsonObject,
        }),
        schema.object({
            /** Remove the handler's target. */
            kind: schema.literal("remove"),
        }),
        schema.object({
            /** Take the position of the mutation's next derived identifier. */
            kind: schema.literal("position"),
        }),
        schema.object({
            /** Run the behaviour the handler wraps with the call's input. */
            kind: schema.literal("next"),
            /** The input. */
            input: JsonObject,
        }),
    ]),
});
/** A handler's request to its store in its run. */
export type StoreRequest = schema.Infer<typeof StoreRequest>;

/** A method's result as JSON: its object's row, its page of rows, or its value. */
export const ObjectHandlerResult = {
    /** Write a call's result as JSON. */
    encode(context: MethodCall, value: unknown): JsonValue {
        // write a value as it is
        const { method, object } = context;
        if (method.result === "value") {
            return schema.json().parse(value ?? null);
        }
        // write a page's rows
        else if (method.result === "page") {
            const { items, ...page } = Page.parse(value);

            return {
                ...JsonObject.parse(page),
                items: items.map((item) => Table.json(object.table, item)),
            };
        }

        return Table.json(object.table, Row.parse(value));
    },

    /** Read a call's result from JSON. */
    decode(context: MethodCall, value: JsonValue): unknown {
        // read a value as it is
        const { method, object } = context;
        if (method.result === "value") {
            return value;
        }
        // read a page's rows
        else if (method.result === "page") {
            const { items, ...page } = EncodedPage.parse(value);

            return { ...page, items: items.map((row) => Table.parse(object.table, row)) };
        }

        return Table.parse(object.table, JsonObject.parse(value));
    },
};
