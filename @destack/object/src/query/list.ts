import { ReplicaSet } from "@destack/sync";
import { Caller } from "@destack/access";
import { ObjectError } from "../error/error.ts";
import { TABLE, Table } from "@destack/db";
import type { Snapshot } from "@destack/db/database";
import { nth, canonicalize, present, schema, type JsonObject } from "@destack/schema";
import { Dataflow, EVERYONE, View } from "@destack/sync/dataflow";
import type * as sync from "@destack/sync";
import type * as syncDataflow from "@destack/sync/dataflow";
import { Page } from "../method/page.ts";
import { PageFields } from "../method/procedure.ts";
import { QueryFields, ViewFields } from "../replica/replica.ts";
import { EventLog } from "./event.ts";
import { nestItem } from "./item.ts";
import type { MethodContext } from "../method/context.ts";
import type { ObjectType } from "../object/object.ts";
import { Execution } from "../method/execution.ts";
import type {} from "@destack/package/import-meta";

/** A rollup's value: a measure of related objects, absent without any. */
export const ROLLUP_VALUE = schema.number().nullable();

/** The query, page and view of a list's input, beside its scope fields. */
const LIST_INPUT = schema.looseObject({ ...QueryFields, ...PageFields, ...ViewFields });
/** The query, page and view of a list's input. */
export type ListInput = schema.Infer<typeof LIST_INPUT>;

/** Read a page of a list call's query rows or its aggregate groups. */
export async function list(call: MethodContext, execution: Execution) {
    // read an events type's rows from the event log at the home, hot and flushed alike
    const input = LIST_INPUT.parse(call.input);
    if (call.object.storage === "events" && !execution.isPredicted) {
        return EventLog.page(call, execution, input);
    }

    // bind the cursor to the query
    const { cursor, limit, at: _at, branch: _branch, ...options } = input;
    const listing = new Page(
        {
            ...(cursor === undefined ? {} : { cursor }),
            ...(limit === undefined ? {} : { limit }),
        },
        [call.object.name, call.scope, canonicalize(options)],
        schema.jsonObject(),
    );

    // compile the query with one extra row
    const compiled = await compile(
        call,
        execution,
        options.aggregate === undefined ? { ...options, limit: listing.limit + 1 } : options,
    );
    const requested = execution.view;
    const position = requested?.position;
    const read = await readList(
        call,
        execution,
        compiled,
        listing.after,
        requested,
        async (dataflow) => {
            // take the root and its groups or rows
            const node = nth(dataflow.roots, 0);

            return node.aggregate === undefined
                ? { node, items: await dataflow.read("list") }
                : { node, groups: await dataflow.results("list") };
        },
    );
    const { node } = read;

    // answer groups at the latest position, refusing an aggregate at another
    if (node.aggregate !== undefined && position !== undefined) {
        throw ObjectError.of(
            "AGGREGATE_AT_POSITION_INVALID",
            "aggregate position is invalid: aggregates can only read the latest position, where access is decided",
        );
    } else if ("groups" in read) {
        return { items: [], cursor: null, groups: read.groups };
    }

    // filter the items the caller could read and split includes and computed values
    const readable = await readableAt(read.items, call, execution);
    const listed = listing.result(readable, (item) =>
        node.table[TABLE].encode(node.position(item.row)),
    );

    return { ...listed, ...split(listed.items, node, compiled, call.object) };
}

/** Read a get call's object with the rollups its type computes, as its caller sees them. */
export async function get(
    call: MethodContext,
    execution: Execution,
): Promise<Readonly<Record<string, unknown>>> {
    // answer a type without rollups with its object as stored
    const target: Readonly<Record<string, unknown>> = present(call.target, "a get call's object");
    if (Object.keys(call.object.rollups).length === 0) {
        return target;
    }

    // compute its rollups through a query of it alone, in the scope the loaded target names
    const id = schema.string().parse(target["id"]);
    const compiled = {
        ...call.relations.compile(call.object, { where: { id }, limit: 1 }),
        scopes: [schema.string().parse(target["scope"])],
    };
    const items = await readList(call, execution, compiled, undefined, execution.view, (dataflow) =>
        dataflow.read("list"),
    );
    const { row } = present(items[0], `the rollups of ${call.object.name} '${id}'`);
    const rolled = Object.keys(call.object.rollups).map((name): [string, number | null] => [
        name,
        ROLLUP_VALUE.parse(row[name]),
    ]);

    return { ...target, ...Object.fromEntries(rolled) };
}

/** Compile a call's query over the scopes the caller sees. */
async function compile(
    call: MethodContext,
    execution: Execution,
    options: Parameters<MethodContext["relations"]["compile"]>[1],
): Promise<sync.Query> {
    // read every scope publishing to a target, else the scopes the caller's replicas hold
    const replicas = new ReplicaSet(Execution.snapshot(execution).database);
    const isTarget = !execution.isPredicted && execution.authorization.isTarget(call.object);
    const replicated = isTarget
        ? await replicas.scopes(call.object.table)
        : await replicas.scopes(call.object.table, call.scope, Caller.principal(call.caller));

    return {
        ...call.relations.compile(call.object, options),
        scopes: [...new Set([...call.object.readScopes(call.chain), ...replicated])],
    };
}

/** Read a call's query through the feed at the committed head, else over its own view. */
async function readList<Value>(
    call: MethodContext,
    execution: Execution,
    compiled: sync.Query,
    cursor: JsonObject | undefined,
    requested: Snapshot | undefined,
    use: (dataflow: Dataflow) => Promise<Value>,
): Promise<Value> {
    // read the committed head through the shared dataflow when the call's view is the committed state
    const after = cursor === undefined ? undefined : Table.decode(call.object.table, cursor);
    const view = Execution.snapshot(execution);
    const isCommitted =
        !execution.isPredicted &&
        requested === undefined &&
        call.object.storage === "durable" &&
        view.database.state === execution.store.database.state &&
        execution.transaction.changes.writes("every") === 0;
    if (isCommitted) {
        const audience = await execution.store.audience(call.scope, execution.authorization);

        return execution.store.feed.read(
            { list: compiled },
            audience,
            after === undefined ? undefined : { row: after, cursor: canonicalize(cursor) },
            use,
        );
    }

    // read the call's own view: a prediction, a requested position, or its uncommitted writes
    const audience = execution.isPredicted
        ? EVERYONE
        : await execution.store.audience(call.scope, execution.authorization, call.object.storage);
    const dataflow = listDataflow(compiled, audience, execution);
    await dataflow.load(await View.of(view.database, requested), after);

    return use(dataflow);
}

/** Build the dataflow listing a call's query, materialized for the call's audience. */
function listDataflow(
    compiled: sync.Query,
    audience: syncDataflow.Audience,
    execution: Execution,
): Dataflow {
    const { database } = Execution.snapshot(execution);

    return new Dataflow(
        { list: compiled },
        {
            audience,
            database,
            changesThrough: Dataflow.changesThrough(database),
            isMaterialized: true,
        },
    );
}

/** Filter the items whose rows the caller could read at the snapshot position. */
async function readableAt(
    read: readonly sync.Item[],
    call: MethodContext,
    execution: Execution,
): Promise<readonly sync.Item[]> {
    // take every item at the latest position
    const snapshot = execution.view;
    if (snapshot?.position === undefined || execution.isPredicted) {
        return read;
    }

    // filter the items whose rows access permits at the snapshot position
    const permitted = new Set(
        await execution.authorization.filterAt(
            read.map((item) => item.row),
            call.permission(),
            snapshot,
            call.scope,
        ),
    );

    return read.filter((item) => permitted.has(item.row));
}

/** Split listed items into their rows with rollups, their includes nested, and requested values. */
function split(
    listed: readonly sync.Item[],
    node: sync.Node,
    compiled: sync.Query,
    object: ObjectType,
) {
    // list the requested computed values, leaving the type's rollups in each item
    const extras = Object.keys(node.extras).filter((name) => !Object.hasOwn(object.rollups, name));
    const values = Object.fromEntries(
        listed.map(({ row }) => [
            schema.string().parse(row["id"]),
            Object.fromEntries(extras.map((name) => [name, node.scalar(name, row[name])])),
        ]),
    );

    // nest each item's included relations in it, leaving the requested values out
    const items = listed.map((item) =>
        Object.fromEntries(
            Object.entries(nestItem(item, compiled)).filter(([name]) => !extras.includes(name)),
        ),
    );

    return { items, ...(extras.length === 0 ? {} : { extras: values }) };
}
