import { TABLE, type RowImage, type Select } from "@destack/db";
import { type DatabaseConnection, Snapshot, type Transaction } from "@destack/db/database";
import { nth } from "@destack/schema";
import { SyncError } from "../error/index.ts";
import type { ObjectReference } from "./reference.ts";
import { scopeTable } from "./table.ts";

/** The package declaring sync's type: the universe. */
export const SYNC_PACKAGE = import.meta.destack.package;

/** The identifier of the universe and its scope. */
const UNIVERSE_ID = "universe";

/** The universe: the deployment, and the root scope every other scope is inside of. */
const universe: ObjectReference & {
    readonly scope: typeof UNIVERSE_ID;
    readonly id: typeof UNIVERSE_ID;
} = {
    packageId: SYNC_PACKAGE.id,
    type: "universe",
    scope: UNIVERSE_ID,
    id: UNIVERSE_ID,
};

/** The universe's scope row, which every chain ends at and no database stores. */
const UNIVERSE_ROW: RowImage<typeof scopeTable> = {
    scope: UNIVERSE_ID,
    parent: UNIVERSE_ID,
    ancestors: [],
    partition: UNIVERSE_ID,
    packageId: universe.packageId,
    type: universe.type,
    suspendedAt: null,
    cappedAt: null,
    fencedAt: null,
    movedTo: null,
};

/** The most scopes a read lists in one condition, half of the 1,000 terms that a condition may have. */
const BATCH_SCOPES = 500;

/** The SQL name of the scope table. */
const SCOPE_TABLE = scopeTable[TABLE].sqlName;

/** Per-database cache of committed scope rows, invalidated on writes to `scopeTable`. */
const SCOPE_CACHE = new WeakMap<
    DatabaseConnection["state"],
    {
        readonly version: number;
        readonly rows: Map<string, RowImage<typeof scopeTable> | undefined>;
    }
>();

/** A scope's chain, storage cap and transfer fence, read from and written to its row. */
export const Scope = {
    table: scopeTable,
    universe,

    /** Read some scopes' rows by identifier, and the universe's when asked, stored nowhere. */
    async read(
        reader: Pick<Snapshot, "read">,
        ids: readonly string[],
    ): Promise<RowImage<typeof scopeTable>[]> {
        // read the stored rows, and the universe's when asked
        const stored = ids.filter((id) => id !== UNIVERSE_ID);
        const rows = stored.length === 0 ? [] : await readStoredScopes(reader, stored);

        return ids.includes(UNIVERSE_ID) ? [...rows, UNIVERSE_ROW] : rows;
    },

    /** Report whether a scope is or lies within another, the universe enclosing every scope. */
    within(row: Pick<RowImage<typeof scopeTable>, "scope" | "ancestors">, outer: string): boolean {
        return outer === row.scope || outer === UNIVERSE_ID || row.ancestors.includes(outer);
    },

    /** Read a scope and every scope below it, nearest first and by key, one level per read. */
    async subtree(reader: Pick<Snapshot, "read">, scope: string): Promise<string[]> {
        // start at the scope and walk down a level at a time
        const subtree = new Set([scope]);
        let level = [scope];
        while (level.length > 0) {
            // read the scopes whose parent is on the last level
            const rows = await readStored(reader, "parent", level);
            level = rows
                .map((row) => row.scope)
                .filter((child) => !subtree.has(child))
                .toSorted((left, right) => (left < right ? -1 : 1));
            for (const child of level) {
                subtree.add(child);
            }
        }

        return [...subtree];
    },

    /** Find the fenced scope in a chain, absent when none is fenced. */
    fenced(links: readonly ScopeLink[]): ScopeLink | undefined {
        return links.find((link) => link.movedTo !== undefined);
    },

    /** Read a scope's chain, nearest first, ending at the universe, refusing an unstored one. */
    async chain(
        reader: Pick<Snapshot, "read">,
        scope: string,
    ): Promise<[...ScopeLink[], ScopeLink]> {
        // refuse a scope whose own row or an ancestor's is missing, naming the nearest missing one
        const chained = (await Scope.chains(reader, [scope])).get(scope);
        if (chained === undefined) {
            const [row] = await Scope.read(reader, [scope]);
            const stored = row === undefined ? [] : await Scope.read(reader, row.ancestors);
            const missing =
                row === undefined
                    ? scope
                    : nth(
                          row.ancestors.filter((id) => !stored.some((each) => each.scope === id)),
                          0,
                      );
            throw SyncError.of(
                "SCOPE_NOT_FOUND",
                missing === scope
                    ? `scope '${scope}' not found`
                    : `scope '${scope}' is invalid: its ancestor '${missing}' not found`,
            );
        }

        return chained;
    },

    /** Read some scopes' chains, each ancestor level once, absent for an unstored one. */
    async chains(
        reader: Pick<Snapshot, "read">,
        scopes: readonly string[],
    ): Promise<Map<string, [...ScopeLink[], ScopeLink]>> {
        // read the scopes' rows and their ancestors' rows by key
        const rows = new Map<string, RowImage<typeof scopeTable>>();
        for (let wanted = [...new Set(scopes)]; wanted.length > 0;) {
            const stored = await Scope.read(reader, wanted);
            for (const row of stored) {
                rows.set(row.scope, row);
            }
            wanted = [...new Set(stored.flatMap((row) => row.ancestors))].filter(
                (id) => !rows.has(id) && !wanted.includes(id),
            );
        }

        // map each scope with a stored chain
        const chains = new Map<string, [...ScopeLink[], ScopeLink]>();
        for (const scope of scopes) {
            const linked = Scope.linked(rows, scope);
            if (linked !== undefined) {
                chains.set(scope, linked);
            }
        }

        return chains;
    },

    /** Link a scope's chain from rows, ending at the universe, absent while a row is missing. */
    linked(
        rows: ReadonlyMap<string, RowImage<typeof scopeTable>>,
        scope: string,
    ): [...ScopeLink[], ScopeLink] | undefined {
        // order the rows from the scope up, until the universe or a missing row
        const links: ScopeLink[] = [];
        let id = scope;
        while (id !== UNIVERSE_ID) {
            const current = rows.get(id);
            if (current === undefined) {
                return undefined;
            }
            if (links.some((link) => link.object.id === current.scope)) {
                throw SyncError.of("SCOPE_INVALID", `scope '${current.scope}' is invalid: cyclic`);
            }
            links.push(Scope.link(current));
            id = current.parent;
        }

        // end at the universe
        return [...links, Scope.link(UNIVERSE_ROW)];
    },

    /** Link a scope's object to its parent from its row. */
    link(row: RowImage<typeof scopeTable>): ScopeLink {
        return {
            object: { packageId: row.packageId, type: row.type, scope: row.parent, id: row.scope },
            parent: row.parent,
            partition: row.partition,
            isSuspended: row.suspendedAt !== null,
            isCapped: row.cappedAt !== null,
            movedTo: row.movedTo ?? undefined,
        };
    },

    /** Read a scope's object and refuse an unknown scope. */
    async object(reader: Pick<Snapshot, "read">, id: string): Promise<ObjectReference> {
        const [link] = await Scope.chain(reader, id);

        return link.object;
    },

    /** Cap a scope's storage from a time, refusing writes but deletes, or lift it with null. */
    async cap(transaction: Transaction, scope: string, cappedAt: number | null): Promise<void> {
        await Scope.change(transaction, scope, { cappedAt });
    },

    /** Send a scope and its subtree to another machine, failing commits that read its chain. */
    async fence(
        transaction: Transaction,
        scope: string,
        machine: string,
        now: number,
    ): Promise<void> {
        await Scope.change(transaction, scope, { fencedAt: now, movedTo: machine });
    },

    /** Lift a scope's fence on the database that now stores it. */
    async unfence(transaction: Transaction, scope: string): Promise<void> {
        await Scope.change(transaction, scope, { fencedAt: null, movedTo: null });
    },

    /** Write some columns of a scope's row in a transaction, refusing an unknown scope. */
    async change(
        transaction: Transaction,
        scope: string,
        changes: Partial<Select<typeof scopeTable>>,
    ): Promise<void> {
        const row = await transaction.read(scopeTable).findFirst({ where: { scope } });
        if (row === undefined) {
            throw SyncError.of("SCOPE_NOT_FOUND", `scope '${scope}' not found`);
        }
        await transaction.write({ table: scopeTable, before: row, after: { ...row, ...changes } });
    },
};

/** One scope of a chain. */
export interface ScopeLink {
    /** The scope's object. */
    readonly object: ObjectReference;
    /** The containing scope. */
    readonly parent: string;
    /** The partition the scope's objects live in. */
    readonly partition: string;
    /** Whether the scope is suspended. */
    readonly isSuspended: boolean;
    /** Whether the scope's storage is capped. */
    readonly isCapped: boolean;
    /** The machine a transfer moves the scope to, while fenced. */
    readonly movedTo: string | undefined;
}

/** Read the stored scope rows with any of several values in a column, in batches. */
async function readStored(
    reader: Pick<Snapshot, "read">,
    column: "scope" | "parent",
    values: readonly string[],
): Promise<RowImage<typeof scopeTable>[]> {
    const starts = Array.from(
        { length: Math.ceil(values.length / BATCH_SCOPES) },
        (_, index) => index * BATCH_SCOPES,
    );
    const batches = await Promise.all(
        starts.map((start) =>
            reader.read(scopeTable).findMany({
                where: { [column]: { in: values.slice(start, start + BATCH_SCOPES) } },
            }),
        ),
    );

    return batches.flat();
}

/** Read stored scope rows by identifier, reusing committed rows on live snapshots. */
async function readStoredScopes(
    reader: Pick<Snapshot, "read">,
    ids: readonly string[],
): Promise<RowImage<typeof scopeTable>[]> {
    // read directly outside live snapshots or when the scope table is not commit-versioned
    const version = scopeVersion(reader);
    if (version === undefined || !(reader instanceof Snapshot)) {
        return await readStored(reader, "scope", ids);
    }

    // reuse cached rows at the same commit version and fetch only missing identifiers
    const { state } = reader.database;
    let cached = SCOPE_CACHE.get(state);
    if (cached === undefined || cached.version !== version) {
        cached = { version, rows: new Map() };
        SCOPE_CACHE.set(state, cached);
    }
    const missing = [...new Set(ids)].filter((id) => !cached.rows.has(id));
    if (missing.length > 0) {
        const fetched = await readStored(reader, "scope", missing);
        if (scopeVersion(reader) === version) {
            const byId = new Map(fetched.map((row) => [row.scope, row] as const));
            for (const id of missing) {
                cached.rows.set(id, byId.get(id));
            }
        } else {
            return await readStored(reader, "scope", ids);
        }
    }

    // collect the matching rows in identifier order, deduplicated
    const result: RowImage<typeof scopeTable>[] = [];
    for (const id of new Set(ids)) {
        const row = cached.rows.get(id);
        if (row !== undefined) {
            result.push(row);
        }
    }

    return result;
}

/** Read the scope table's commit version for a live snapshot, absent when uncacheable. */
function scopeVersion(reader: Pick<Snapshot, "read">): number | undefined {
    // cache only live snapshots outside transactions when the watch versions the scope table
    if (!(reader instanceof Snapshot) || !reader.isLive) {
        return undefined;
    }
    const { database } = reader;
    const { commits } = database.state;
    if (
        database.driver.transaction !== undefined ||
        !commits.isComplete ||
        !commits.isVersioned(SCOPE_TABLE)
    ) {
        return undefined;
    }

    return commits.versions([SCOPE_TABLE])[0];
}
