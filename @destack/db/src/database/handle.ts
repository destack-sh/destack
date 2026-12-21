import { canonicalize, Digest, type JsonObject, schema } from "@destack/schema";
import type { Opener, Snapshotter, ContentStore } from "@destack/resource";
import type { DatabaseConnection } from "./connection.ts";
import { mergeStates, relax } from "../migration/merge.ts";
import type { TableState } from "../migration/state.ts";
import type { TableDescription } from "../table/description.ts";
import type { DatabasePlan } from "../migration/plan.ts";
import { Order } from "../query/order.ts";
import type { Row } from "../table/row.ts";
import { TABLE, Table } from "../table/table.ts";
import { BLOB_TABLES } from "../blob/table.ts";
import type { Kind, Provisioning } from "@destack/package";

/** The rows one read of a snapshot takes: 1000 rows of about 500 B make a read near 500 kB. */
const SNAPSHOT_READ_ROWS = 1000;

/** The shift that leaves a row hash's high 10 bits, which end a page when zero. */
const PAGE_BOUNDARY_SHIFT = 22;

/** The most rows of a page that no row ends sooner: 8192, missed once in e^8 pages. */
const PAGE_MAX_ROWS = 8192;

/** The FNV-1a 32-bit offset basis. */
const FNV_OFFSET = 0x811c9dc5;

/** The FNV-1a 32-bit prime. */
const FNV_PRIME = 0x01000193;

/** A snapshot of a database's rows: each table's pages of encoded rows, each page by its digest. */
const SnapshotManifest = schema.object({
    /** The digests of each table's pages of encoded rows, by the table's SQL name. */
    tables: schema.record(schema.string(), schema.array(Digest)),
});

/** A page of encoded rows. */
const SnapshotPage = schema.array(schema.jsonObject());

/** Rewrite a row of a table, such as wrapping its host-bound values for another host. */
type RowRewrite = (table: Table, row: Row) => Promise<Row>;

/** A resource's tables on its host's connection, and how they migrate. */
export interface DatabaseHandle {
    /** The connection, which the host keeps open. */
    readonly database: DatabaseConnection;
    /** The tables of the handle's desired states and those migrated beside, which a copy reads. */
    readonly tables: readonly Table[];
    /** Migrate the database to its tables and some beside them, dropping earlier ones beside. */
    readonly migrate: (beside: readonly Table[]) => Promise<void>;
}

/** Plan, apply and open a host's databases. */
export const DatabaseHandle = {
    /** Diff the applied state of a resource's tables on a connection against its desired states. */
    plan(
        database: DatabaseConnection,
        desired: readonly (readonly TableState[])[],
        id: string,
    ): Promise<DatabasePlan> {
        return database.plan(mergeStates(desired), id);
    },

    /** Retain the older states' tables and columns the active states leave out, nullable. */
    retain(
        active: readonly (readonly TableState[])[],
        older: readonly (readonly TableState[])[],
    ): TableState[] {
        // merge the active tables
        const declared = mergeStates(active).declared;

        // index the older owned tables, the newest first
        const tables = older.flat().filter((state) => state.isReplicated !== true);
        const names = new Set(
            declared.flatMap((state) =>
                state.moved?.table === undefined
                    ? [state.table.name]
                    : [state.table.name, state.moved.table],
            ),
        );

        // add each declared table's older columns
        const extended = declared.flatMap((state) => {
            // find its older tables and known columns
            const previous = tables.filter(
                (each) =>
                    each.table.name === state.table.name || each.table.name === state.moved?.table,
            );
            const known = new Set([
                ...state.table.columns.map((column) => column.name),
                ...Object.values(state.moved?.columns ?? {}),
            ]);

            // take each older column once, nullable
            const old = new Map<string, TableDescription["columns"][number]>();
            for (const column of previous.flatMap((each) => each.table.columns)) {
                if (
                    !known.has(column.name) &&
                    column.generated === undefined &&
                    !old.has(column.name)
                ) {
                    old.set(column.name, relax(column));
                }
            }
            if (old.size === 0) {
                return [];
            }
            const columns = [...old.values()];
            const properties = Object.fromEntries(
                columns.map((column) => [column.name, column.name]),
            );

            return [
                {
                    ...state,
                    table: { ...state.table, columns: [...state.table.columns, ...columns] },
                    properties: { ...state.properties, ...properties },
                },
            ];
        });

        // add each older table the active tables leave out, once
        const left = new Map<string, TableState>();
        for (const state of tables) {
            if (!names.has(state.table.name) && !left.has(state.table.name)) {
                left.set(state.table.name, state);
            }
        }

        return [...extended, ...left.values()];
    },

    /** Describe the tables some desired states declare together. */
    tables(desired: readonly (readonly TableState[])[]): Table[] {
        return mergeStates(desired).declared.map((state) => Table.describe(state));
    },

    /** Describe the tables some desired states have beyond the ones they only replicate. */
    owned(desired: readonly (readonly TableState[])[]): Table[] {
        return mergeStates(desired)
            .declared.filter((state) => state.isReplicated !== true)
            .map((state) => Table.describe(state));
    },

    /** Open the tables of the desired states on a connection its host keeps open, in its scope. */
    open(
        database: DatabaseConnection,
        desired: readonly (readonly TableState[])[],
        id: string,
        scope: string,
    ): DatabaseHandle {
        // declare the desired tables on the host's connection
        const described = DatabaseHandle.tables(desired);
        database.state.declare(described);
        let tables = described;

        return {
            database,
            get tables() {
                return tables;
            },
            migrate: async (beside) => {
                // migrate the resource's tables beside the desired ones, which the migration declares
                await database.migrate(beside, { states: desired, manager: id, scope });
                tables = [...described, ...beside];
            },
        };
    },

    /** List the tables a snapshot copies: all but the blob rows, which place this host's bytes. */
    copied(tables: readonly Table[]): Table[] {
        return tables.filter((table) => !BLOB_TABLES.some((blobs) => blobs === table));
    },

    /** Copy every row of the handle's tables into a store as content-addressed pages. */
    async snapshot(
        handle: Pick<DatabaseHandle, "database" | "tables">,
        store: Pick<ContentStore, "write">,
        rewrite?: RowRewrite,
    ): Promise<Digest> {
        // read each table's rows in content-defined pages, in one read transaction
        const tables: Record<string, Digest[]> = {};
        await handle.database.transaction(
            async (transaction) => {
                for (const table of DatabaseHandle.copied(handle.tables)) {
                    const pages: Digest[] = [];
                    for await (const rows of pagesOf(transaction, table)) {
                        // rewrite the page's rows and store the page under its digest
                        const rewritten =
                            rewrite === undefined
                                ? rows
                                : await Promise.all(rows.map((row) => rewrite(table, row)));
                        const encoded = rewritten.map((row) => table[TABLE].encode(row));
                        pages.push(await write(store, canonicalize(encoded)));
                    }
                    tables[table[TABLE].sqlName] = pages;
                }
            },
            { isReadOnly: true, isolationLevel: "repeatable read" },
        );

        return write(store, canonicalize({ tables }));
    },

    /** Restore a snapshot's rows into the handle's tables, rewriting rows on the way. */
    async restore(
        handle: Pick<DatabaseHandle, "database" | "tables">,
        digest: Digest,
        store: Pick<ContentStore, "read">,
        rewrite?: RowRewrite,
        base?: Digest,
    ): Promise<void> {
        // read the snapshot's pages and the base's
        const manifest = await readManifest(store, digest);
        const held = base === undefined ? { tables: {} } : await readManifest(store, base);

        // replace the rows of pages the snapshot lacks, checking references at commit
        await handle.database.transaction(
            async (transaction) => {
                for (const table of DatabaseHandle.copied(handle.tables)) {
                    // take out the rows of the pages that left
                    const pages = manifest.tables[table[TABLE].sqlName] ?? [];
                    const previous = held.tables[table[TABLE].sqlName] ?? [];
                    for (const page of previous.filter((entry) => !pages.includes(entry))) {
                        const rows = await readPage(store, table, page);
                        if (rows.length > 0) {
                            await transaction.remove(table, rows);
                        }
                    }

                    // insert the rows of the pages that arrived
                    for (const page of pages.filter((entry) => !previous.includes(entry))) {
                        const decoded = await readPage(store, table, page);
                        const rows =
                            rewrite === undefined
                                ? decoded
                                : await Promise.all(decoded.map((row) => rewrite(table, row)));
                        if (rows.length > 0) {
                            await transaction.insert(table).values(rows);
                        }
                    }
                }
            },
            { constraints: "deferred" },
        );
    },

    /** Snapshot and restore an opener's databases, each opened for the copy. */
    snapshotter<Provisioned extends Kind<schema.Schema, Provisioning>>(
        opener: Opener<Provisioned, DatabaseHandle>,
    ): Snapshotter<Provisioned> {
        return {
            snapshot: async (record, desired, store) =>
                DatabaseHandle.snapshot(await opener.open(record, desired), store),
            restore: async (record, desired, digest, store, _recipient, base) => {
                const opened = await opener.open(record, desired);
                await DatabaseHandle.restore(opened, digest, store, undefined, base);
            },
        };
    },
};

/** Read a table's rows in key order, in pages ending at rows whose content hashes to a break. */
async function* pagesOf(database: DatabaseConnection, table: Table): AsyncGenerator<Row[]> {
    // seek in key order and gather rows into the current page
    const order = Order.complete([], table);
    let page: Row[] = [];
    let last: Row | undefined;
    do {
        // read the next rows in key order
        const rows: Row[] = await database
            .select()
            .from(table)
            .where(last === undefined ? undefined : Order.after(order, table, last))
            .orderBy(...Order.render(order, table))
            .limit(SNAPSHOT_READ_ROWS);
        last = rows.length === SNAPSHOT_READ_ROWS ? rows.at(-1) : undefined;

        // end a page after a page's last row or at its most rows
        for (const row of rows) {
            page.push(row);
            const hash = fnv(canonicalize(table[TABLE].encode(row)));
            if (hash >>> PAGE_BOUNDARY_SHIFT === 0 || page.length === PAGE_MAX_ROWS) {
                yield page;
                page = [];
            }
        }
    } while (last !== undefined);

    // end the last page
    if (page.length > 0) {
        yield page;
    }
}

/** Hash text with FNV-1a over its UTF-16 code units. */
function fnv(text: string): number {
    let hash = FNV_OFFSET;
    for (let index = 0; index < text.length; index++) {
        hash = Math.imul(hash ^ text.charCodeAt(index), FNV_PRIME);
    }

    return hash >>> 0;
}

/** Read a snapshot's manifest from a store. */
async function readManifest(
    store: Pick<ContentStore, "read">,
    digest: Digest,
): Promise<{ readonly tables: Record<string, Digest[]> }> {
    return SnapshotManifest.parse(JSON.parse(await read(store, digest)));
}

/** Read a page of a table's rows from a store. */
async function readPage(
    store: Pick<ContentStore, "read">,
    table: Table,
    digest: Digest,
): Promise<Row[]> {
    const encoded = SnapshotPage.parse(JSON.parse(await read(store, digest)));

    return encoded.map((row: JsonObject) => Table.decode(table, row));
}

/** Store text under its digest. */
function write(store: Pick<ContentStore, "write">, text: string): Promise<Digest> {
    return store.write(chunked(new TextEncoder().encode(text)));
}

/** Read the text stored under a digest. */
async function read(store: Pick<ContentStore, "read">, digest: Digest): Promise<string> {
    // decode the chunks as one text
    const decoder = new TextDecoder();
    let text = "";
    for await (const chunk of store.read(digest)) {
        text += decoder.decode(chunk, { stream: true });
    }

    return text + decoder.decode();
}

/** Yield bytes as one chunk. */
async function* chunked(bytes: Uint8Array): AsyncIterable<Uint8Array> {
    yield bytes;
}
