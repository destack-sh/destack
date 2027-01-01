import { canonicalize, Version } from "@destack/schema";
import { Order } from "../query/order.ts";
import type { TableDescription } from "../table/description.ts";
import { type AppliedState, logOf, previousNames, previousOf, type TableState } from "./state.ts";

/** The merged table states of several declarations, and their conflicts. */
export interface Merge {
    /** The union of each table's declared states. */
    readonly declared: readonly TableState[];
    /** The conflicting tables with their reasons. */
    readonly conflicts: readonly { readonly table: string; readonly reason: string }[];
}

/** Merge the table states of several declarations. */
export function mergeStates(declarations: readonly (readonly TableState[])[]): Merge {
    // group each table's states
    const groups = new Map<string, TableState[]>();
    for (const state of declarations.flat()) {
        groups.set(state.table.name, [...(groups.get(state.table.name) ?? []), state]);
    }

    // merge each table's states
    const declared: TableState[] = [];
    const conflicts: { table: string; reason: string }[] = [];
    for (const [name, stated] of groups) {
        // take the declarations of the table's owner over those replicating it
        const owned = stated.filter((state) => state.isReplicated !== true);
        const states = owned.length > 0 ? owned : stated;
        const distinct =
            states.length === 1
                ? states
                : [...new Map(states.map((state) => [canonicalize(state), state])).values()];
        const [only] = distinct;
        const merged =
            distinct.length === 1 && only !== undefined ? { state: only } : mergeTable(distinct);
        declared.push(merged.state);
        if (merged.reason !== undefined) {
            conflicts.push({ table: name, reason: merged.reason });
        }
    }

    // block renaming a table still used under its old name
    for (const state of declared) {
        const previous = state.moved?.table;
        if (previous !== undefined && groups.has(previous)) {
            conflicts.push({
                table: state.table.name,
                reason: `a running release still uses ${previous}`,
            });
        }
    }

    return { declared, conflicts };
}

/** Add undeclared applied tables and owned undeclared nullable columns to declared tables. */
export function retainStates(
    declared: readonly TableState[],
    applied: readonly AppliedState[],
): TableState[] {
    // extend only owned tables with undeclared columns, as replicated tables reload on schema changes
    const owned = applied.filter(({ state }) => state.isReplicated !== true);
    const names = new Set(
        declared.flatMap((state) =>
            state.moved?.table === undefined
                ? [state.table.name]
                : [state.table.name, state.moved.table],
        ),
    );

    // extend each declared table by its other applied columns
    const extended = declared.map((state) => {
        // find its undeclared columns, with the ones a bridge writes
        const previous = previousOf(state, owned)?.state;
        const bridges = (previous?.bridges ?? []).filter(
            ({ to }) =>
                state.table.columns.some(({ name }) => name === to) &&
                state.moved?.columns[to] !== undefined,
        );
        const bridged = new Set(bridges.map(({ from }) => from));
        const stored = new Set(previous?.table.columns.map(({ name }) => name));
        const known = new Set([
            ...state.table.columns.map((column) => column.name),
            ...state.table.columns
                .map(({ name }) => previousNames(state, name).find((each) => stored.has(each)))
                .filter((name) => name !== undefined && !bridged.has(name)),
        ]);
        const left = (previous?.table.columns ?? [])
            .filter((column) => !known.has(column.name) && column.generated === undefined)
            .map((column) => relax(column));
        if (previous === undefined || left.length === 0) {
            return state;
        }
        const columns = [...state.table.columns, ...left];
        const log = mergedLog(state, [state, previous], columns);

        return {
            ...state,
            table: { ...state.table, columns },
            ...mergeBlobs(columns, [state, previous]),
            properties: mergeProperties(columns, [state, previous]),
            ...(log ? { log } : {}),
            ...(bridges.length === 0 ? {} : { bridges: [...(state.bridges ?? []), ...bridges] }),
        };
    });

    // add the undeclared tables, whether owned or replicated
    const others = applied
        .map(({ state }) => state)
        .filter((state) => !names.has(state.table.name));

    return [...extended, ...others];
}

/** Merge one table's states into the newest and add older columns. */
function mergeTable(states: readonly TableState[]): {
    readonly state: TableState;
    readonly reason?: string;
} {
    // start from the newest release and bridge renamed columns still in use
    const newest = newestOf(states);
    const others = states.filter((state) => state !== newest);
    const { moves, bridges } = bridgeMoves(newest, others);

    // relax bridged columns the older release leaves empty and add older columns
    const bridged = new Set(bridges.map((bridge) => bridge.to));
    const columns = newest.table.columns.map((column) =>
        bridged.has(column.name) ? relax(column) : column,
    );
    const disagreement = addOlderColumns(columns, others, bridged);
    if (disagreement !== undefined) {
        return { state: newest, reason: disagreement };
    }

    // unite named constraints and indexes
    const ordered = [newest, ...others];
    const constraints = unite(ordered.map((state) => state.table.constraints));
    const indexes = unite(ordered.map((state) => state.table.indexes));
    const conflict = constraints.conflict ?? indexes.conflict;
    if (conflict !== undefined) {
        return { state: newest, reason: `releases disagree on ${conflict}` };
    }
    const table: TableDescription = {
        ...newest.table,
        columns,
        constraints: constraints.entries,
        indexes: indexes.entries,
    };

    // require agreement on the log
    const logs = new Set(states.map((state) => logOf(state)));
    if (logs.size > 1) {
        return { state: newest, reason: "releases disagree on the table's log" };
    }

    // log every retained column
    const log = mergedLog(newest, states, columns);

    return {
        state: {
            ...newest,
            table,
            ...mergeBlobs(columns, ordered),
            properties: mergeProperties(columns, ordered),
            ...(log ? { log } : {}),
            ...(newest.moved ? { moved: { ...newest.moved, columns: moves } } : {}),
            ...(bridges.length === 0 ? {} : { bridges }),
        },
    };
}

/** Pick the newest release's state. */
function newestOf(states: readonly TableState[]): TableState {
    const [newest] = states.toSorted(
        (left, right) =>
            Version.compare(right.package.version, left.package.version) ||
            Number(renames(right, states)) - Number(renames(left, states)) ||
            Order.codePoints(canonicalize(left), canonicalize(right)),
    );
    if (newest === undefined) {
        throw new TypeError("merging a table needs at least one state");
    }

    return newest;
}

/** Turn the newest state's moves of columns another release still declares into bridges. */
function bridgeMoves(
    newest: TableState,
    others: readonly TableState[],
): {
    readonly moves: Record<string, string>;
    readonly bridges: NonNullable<TableState["bridges"]>[number][];
} {
    // bridge each moved column another release still declares
    const moves = { ...newest.moved?.columns };
    const bridges = [...(newest.bridges ?? [])];
    const declared = new Set(
        others.flatMap((state) => state.table.columns.map((column) => column.name)),
    );
    for (const { name } of newest.table.columns) {
        const previous = previousNames(newest, name).find((each) => declared.has(each));
        if (previous !== undefined) {
            delete moves[name];
            bridges.push({ from: previous, to: name });
        }
    }

    return { moves, bridges };
}

/** Read each column's property in the newest state with it, or its own name for a used one. */
function mergeProperties(
    columns: TableDescription["columns"],
    ordered: readonly TableState[],
): TableState["properties"] {
    // give each property to the first column with it
    const properties: Record<string, string> = {};
    const used = new Set<string>();
    for (const { name } of columns) {
        const found = ordered.find((state) => Object.hasOwn(state.properties, name));
        const property = found?.properties[name] ?? name;
        properties[name] = used.has(property) ? name : property;
        used.add(property);
    }

    return properties;
}

/** Read what each blob column does in the newest state recording it, none with one unrecorded. */
export function mergeBlobs(
    columns: TableDescription["columns"],
    ordered: readonly TableState[],
): Pick<TableState, "blobs"> {
    // find the states recording their blob columns
    const recorded = ordered.filter((state) => state.blobs !== undefined);
    const blobs: NonNullable<TableState["blobs"]> = {};

    // read each column from the newest state with it
    for (const { name } of columns) {
        // leave the table unrecorded with a column only an earlier engine applied
        const found = recorded.find((state) =>
            state.table.columns.some((each) => each.name === name),
        );
        if (found === undefined) {
            return {};
        }

        // take what the column does
        const blob = found.blobs?.[name];
        if (blob !== undefined) {
            blobs[name] = blob;
        }
    }

    return { blobs };
}

/** Add the older releases' columns the newest lacks. */
function addOlderColumns(
    columns: TableDescription["columns"][number][],
    others: readonly TableState[],
    bridged: ReadonlySet<string>,
): string | undefined {
    const byName = new Map(columns.map((column) => [column.name, column]));
    for (const state of others) {
        for (const column of state.table.columns) {
            // add a missing column unless an older release keys by it
            const existing = byName.get(column.name);
            if (existing === undefined) {
                if (isKeyColumn(state, column.name)) {
                    return `releases disagree on the key ${column.name}`;
                }
                const retained = relax(column);
                columns.push(retained);
                byName.set(column.name, retained);
            }
            // refuse an unbridged column declared differently
            else if (!bridged.has(column.name) && canonicalize(existing) !== canonicalize(column)) {
                return `releases disagree on column ${column.name}`;
            }
        }
    }

    return undefined;
}

/** Report whether a column is in a state's primary key. */
function isKeyColumn(state: TableState, name: string): boolean {
    return state.table.constraints.some(
        (constraint) => constraint.kind === "primaryKey" && constraint.columns.includes(name),
    );
}

/** Log each of some columns that any state logs. */
function mergedLog(
    newest: TableState,
    states: readonly TableState[],
    columns: TableDescription["columns"],
): TableState["log"] {
    const present = new Set(columns.map(({ name }) => name));
    const merge = (list: "columns" | "exact" | "binary" | "compared") =>
        union(states.map((state) => state.log?.[list] ?? [])).filter((name) => present.has(name));

    return (
        newest.log && {
            ...newest.log,
            columns: merge("columns"),
            exact: merge("exact"),
            binary: merge("binary"),
            compared: merge("compared"),
        }
    );
}

/** Make a required column without a default nullable. */
export function relax(
    column: TableDescription["columns"][number],
): TableDescription["columns"][number] {
    return column.nullable || column.default !== undefined || column.generated !== undefined
        ? column
        : { ...column, nullable: true };
}

/** Unite named entries, or name the first differing entry. */
function unite<Entry extends { readonly name: string }>(
    lists: readonly (readonly Entry[])[],
): { entries: Entry[]; conflict?: string } {
    const united = new Map<string, Entry>();
    for (const entry of lists.flat()) {
        const existing = united.get(entry.name);
        if (existing !== undefined && canonicalize(existing) !== canonicalize(entry)) {
            return { entries: [], conflict: entry.name };
        }
        united.set(entry.name, existing ?? entry);
    }

    return { entries: [...united.values()] };
}

/** Unite name lists in order. */
function union(lists: readonly (readonly string[])[]): string[] {
    return [...new Set(lists.flat())];
}

/** Report whether a release renames a column another release still declares. */
function renames(state: TableState, states: readonly TableState[]): boolean {
    return Object.values(state.moved?.columns ?? {}).some((previous) =>
        states.some(
            (other) =>
                other !== state && other.table.columns.some((column) => column.name === previous),
        ),
    );
}
