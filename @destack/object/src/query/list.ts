import { included, ReplicaSet } from "@destack/sync";
import { Caller } from "@destack/access";
import { ObjectError } from "../error/error.ts";
import { Search, TABLE, Table, type OpenCondition } from "@destack/db";
import type { Snapshot } from "@destack/db/database";
import { nth, canonicalize, present, schema, type JsonObject } from "@destack/schema";
import { type Audience, Dataflow, EVERYONE, Run } from "@destack/sync/dataflow";
import type * as sync from "@destack/sync";
import { Page } from "../method/page.ts";
import type { PageFields } from "../method/procedure.ts";
import type { QueryFields, ViewFields } from "../replica/replica.ts";
import { EventLog } from "./event.ts";
import { nestItem } from "./item.ts";
import type { MethodCall } from "../method/call.ts";
import type { ObjectType } from "../object/object.ts";
import type { Follower } from "../server/follower.ts";
import type { Authorization } from "../server/authorization.ts";
import { Searchable } from "../trait/searchable.ts";
import type { ObjectStore } from "../server/store.ts";

/** A rollup's value: a measure of related objects, absent without any. */
export const ROLLUP_VALUE = schema.number().nullable();

/** Read a rollup value as a number or null without schema re-parsing. */
export function rollupValue(value: unknown): number | null {
    if (value === null || typeof value === "number") {
        return value;
    }
    throw new TypeError("rollup value is not a number or null");
}

/** The query, page and view of a list's input. */
export type ListInput = {
    readonly [
        Key in keyof (typeof QueryFields & typeof PageFields & typeof ViewFields)
    ]?: schema.Infer<(typeof QueryFields & typeof PageFields & typeof ViewFields)[Key]>;
};

/** Report whether a call's input is an object of list options. */
function isListInput(value: unknown): value is ListInput {
    return typeof value === "object" && value !== null;
}

/** Read a page of a list call's query rows or its aggregate groups. */
export async function list(call: MethodCall) {
    // read an events type's rows from the event log at the home, hot and flushed alike
    const input: unknown = call.input;
    if (!isListInput(input)) {
        throw new TypeError("list call input is not an object");
    }
    if (call.object.storage === "events" && !call.isPredicted) {
        return EventLog.page(call, input);
    }

    // bind the cursor to the query
    const { cursor, limit, at: _at, branch: _branch, ...options } = input;
    let hasOptions = false;
    for (const name in options) {
        if (Object.hasOwn(options, name)) {
            hasOptions = true;
            break;
        }
    }
    const listing = new Page(
        {
            ...(cursor === undefined ? {} : { cursor }),
            ...(limit === undefined ? {} : { limit }),
        },
        [call.object.name, call.scope, hasOptions ? canonicalize(options) : "{}"],
        schema.jsonObject(),
    );

    // compile the query with one extra row
    const compiled = await compile(
        call,
        options.aggregate === undefined ? { ...options, limit: listing.limit + 1 } : options,
    );
    const requested = call.execution.view;
    const position = requested?.position;
    const read = await readList(call, compiled, listing.after, requested, async (dataflow) => {
        // take the root and its groups or rows
        const node = nth(dataflow.roots, 0);

        return node.aggregate === undefined
            ? { node, items: await dataflow.read("list") }
            : { node, groups: await dataflow.results("list") };
    });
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
    const readable = await readableAt(read.items, call);
    const listed = listing.result(readable, (item) =>
        node.table[TABLE].encode(node.position(item.row)),
    );

    return { ...listed, ...split(listed.items, node, compiled, call.object) };
}

/** Stream a list call's page whenever its watched tables commit, until aborted. */
export async function* watch(call: MethodCall) {
    // refuse events types, which live only in the event log
    if (call.object.storage === "events") {
        throw ObjectError.of(
            "READ_INVALID",
            `watch of '${call.object.plural}' is invalid: events must be read without watching`,
        );
    }

    // collect the tables whose commits can change this query's rows or access
    const input: unknown = call.input;
    if (!isListInput(input)) {
        throw new TypeError("watch call input is not an object");
    }
    const { cursor: _cursor, limit: _limit, at: _at, branch: _branch, ...options } = input;
    const compiled = await compile(call, options);
    const tables = [...queryTables(compiled), ...call.execution.store.watched];

    // yield each distinct page, sleeping on the commit log between updates
    let previous: string | undefined;
    while (!call.signal.aborted) {
        const page = await list(call);
        const serialized = canonicalize(page);
        if (serialized !== previous) {
            previous = serialized;
            yield page;
        }
        await call.wait(tables);
    }
}

/** Collect every table a compiled query and its included relations read. */
function queryTables(query: sync.Query): Table[] {
    const tables: Table[] = [query.table];
    for (const name of Object.keys(query.with ?? {})) {
        tables.push(...queryTables(included(query, name).query));
    }

    return tables;
}

/** Read a get call's object with the rollups its type computes, as its caller sees them. */
export function get(call: MethodCall): Readonly<Record<string, unknown>> {
    // return the target directly when the type has no rollups
    const target: Readonly<Record<string, unknown>> = present(call.target, "a get call's object");
    const names = Object.keys(call.object.rollups);
    if (names.length === 0) {
        return target;
    }

    // verify each rollup value
    const result: Record<string, unknown> = { ...target };
    for (const name of names) {
        result[name] = rollupValue(target[name]);
    }

    return result;
}

/** Compile a call's query over the scopes the caller sees. */
async function compile(
    call: MethodCall,
    options: Parameters<MethodCall["relations"]["compile"]>[1],
): Promise<sync.Query> {
    // read every scope publishing to a target, else the scopes the caller's replicas hold
    const replicas = new ReplicaSet(call.snapshot.database);
    const isTarget = !call.isPredicted && call.authorization.isTarget(call.object);
    const replicated = isTarget
        ? await replicas.scopes(call.object.table)
        : await replicas.scopes(call.object.table, call.scope, Caller.principal(call.caller));

    // rewrite text-backed SEARCH clauses (including text-bearing extensions) via search_document
    const resolvedOptions =
        !call.isPredicted && hasTextSearch(call.object) && options.where !== undefined
            ? {
                  ...options,
                  where: await rewriteTextSearch(call, call.object, options.where),
              }
            : options;

    return {
        ...call.relations.compile(call.object, resolvedOptions),
        scopes: [...new Set([...call.object.readScopes(call.chain), ...replicated])],
    };
}

/** Report whether an object or any of its searchable extensions searches rich-text fields. */
function hasTextSearch(object: ObjectType): boolean {
    if (object.text.length > 0) {
        return true;
    }

    return object.extensions.some(
        (extension) => extension.search !== undefined && hasTextSearch(extension),
    );
}

/** Rewrite `SEARCH` clauses on text-bearing objects and extensions via `search_document`. */
async function rewriteTextSearch(
    call: MethodCall,
    object: ObjectType,
    condition: OpenCondition,
): Promise<OpenCondition> {
    // resolve any direct SEARCH clause and recurse through logical combinators
    const { SEARCH: search, AND: all, OR: any, NOT: negated, ...rest } = condition;
    const next: Record<string, OpenCondition[string]> = { ...rest };
    const extra: OpenCondition[] = [];
    if (typeof search === "string") {
        const extensions = object.extensions.filter((extension) => extension.search !== undefined);
        // match via search_document directly when there are no searchable extensions
        if (extensions.length === 0) {
            const ids = await call.execution.store.searchIndex.matchIds(call.scope, object, search);
            extra.push({ id: { in: [...ids] } });
        }
        // expand each word across the object and its searchable extensions via search_document
        else {
            for (const word of Search.parse(search).words) {
                const branches: OpenCondition[] = [];
                const ids = await call.execution.store.searchIndex.matchIds(
                    call.scope,
                    object,
                    word,
                );
                branches.push({ id: { in: [...ids] } });
                for (const extension of extensions) {
                    const extensionIds = await call.execution.store.searchIndex.matchIds(
                        call.scope,
                        extension,
                        word,
                    );
                    branches.push({ [extension.name]: { id: { in: [...extensionIds] } } });
                }
                extra.push(branches.length === 1 ? (branches[0] ?? {}) : { OR: branches });
            }
        }
    }
    if (Array.isArray(all)) {
        const mapped = await Promise.all(
            Searchable.readConditions(all).map((entry) => rewriteTextSearch(call, object, entry)),
        );
        next["AND"] = [...mapped, ...extra];
    } else if (extra.length > 0) {
        if (
            extra.length === 1 &&
            Object.keys(rest).length === 0 &&
            any === undefined &&
            negated === undefined
        ) {
            return extra[0] ?? {};
        }
        next["AND"] = extra;
    }
    if (Array.isArray(any)) {
        next["OR"] = await Promise.all(
            Searchable.readConditions(any).map((entry) => rewriteTextSearch(call, object, entry)),
        );
    }
    if (Searchable.isCondition(negated)) {
        next["NOT"] = await rewriteTextSearch(call, object, negated);
    }

    return next;
}

/** Read a call's query through the feed at the committed head, else over its own view. */
async function readList<Value>(
    call: MethodCall,
    compiled: sync.Query,
    cursor: JsonObject | undefined,
    requested: Snapshot | undefined,
    use: (dataflow: Dataflow) => Promise<Value>,
): Promise<Value> {
    // read the committed head through the shared dataflow when the call's view is the committed state
    const after = cursor === undefined ? undefined : Table.decode(call.object.table, cursor);
    const view = call.snapshot;
    const isCommitted =
        !call.isPredicted &&
        requested === undefined &&
        call.object.storage === "durable" &&
        view.database.state === call.execution.store.database.state &&
        call.transaction.changes.writes("every") === 0;
    if (isCommitted) {
        const audience = await listAudience(
            call,
            call.execution.store,
            call.authorization,
            compiled,
        );

        return call.execution.store.feed.read(
            { list: compiled },
            audience,
            after === undefined ? undefined : { row: after, cursor: canonicalize(cursor) },
            use,
        );
    }

    // read the call's own view: a prediction, a requested position, or its uncommitted writes
    const audience = call.isPredicted
        ? EVERYONE
        : await listAudience(call, call.execution.store, call.authorization, compiled);
    const dataflow = listDataflow(call, compiled, audience);
    await dataflow.load(await Run.of(view.database, requested, audience), after);

    return use(dataflow);
}

/** Open the audience of a call's list, refusing a caller whose grants do not give `list`. */
async function listAudience(
    call: MethodCall,
    store: ObjectStore,
    authorization: Authorization,
    compiled: sync.Query,
): Promise<Follower> {
    const audience = await store.audience(call.scope, authorization, call.object.storage);
    audience.requireListed(compiled.table);

    return audience;
}

/** Build the dataflow listing a call's query, materialized for the call's audience. */
function listDataflow(call: MethodCall, compiled: sync.Query, audience: Audience): Dataflow {
    const { database } = call.snapshot;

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
    call: MethodCall,
): Promise<readonly sync.Item[]> {
    // take every item at the latest position
    const snapshot = call.execution.view;
    if (snapshot?.position === undefined || call.isPredicted) {
        return read;
    }

    // filter the items whose rows access permits at the snapshot position
    const permitted = new Set(
        await call.authorization.filterAt(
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
    // return nested items directly when no extra computed values were requested
    const extras = Object.keys(node.extras).filter((name) => !Object.hasOwn(object.rollups, name));
    if (extras.length === 0) {
        return { items: listed.map((item) => nestItem(item, compiled)) };
    }

    // list the requested computed values, leaving the type's rollups in each item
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

    return { items, extras: values };
}
