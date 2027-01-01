import { canonicalize, type Digest, type schema } from "@destack/schema";
import type { ChangeCount, ContentStore, Opener, Snapshotter } from "@destack/resource";
import type { DatabaseConnection } from "./connection.ts";
import { mergeStates } from "../migration/merge.ts";
import {
    decodeState,
    localName,
    localState,
    readStored,
    readTables,
    type TableState,
} from "../migration/state.ts";
import type { SQLWrapper } from "../sql/index.ts";
import type { DatabasePlan } from "../migration/plan.ts";
import { TABLE, Table } from "../table/table.ts";
import type { Kind, Provisioning } from "@destack/package";
import { DatabaseDifference } from "./difference.ts";
import {
    DatabaseSnapshot,
    type PageEnvironment,
    PageWriter,
    type RowRewrite,
    SnapshotPage,
} from "./snapshot.ts";

/** A resource's tables on its host's connection, and how they migrate. */
export interface DatabaseHandle {
    /** The connection, which the host keeps open. */
    readonly database: DatabaseConnection;
    /** The tables of the handle's desired states and those migrated beside, which a copy reads. */
    readonly tables: readonly Table[];
    /** Migrate the database to its tables and some beside them, dropping earlier ones beside. */
    readonly migrate: (beside: readonly Table[]) => Promise<void>;
}

/** Which rows a snapshot copies, and what it writes of them. */
export interface DatabaseSnapshotOptions {
    /** Match the rows of a table to copy, all by default. */
    readonly where?: (table: Table) => SQLWrapper | undefined;
    /** Rewrite each row, such as wrapping its host-bound values. */
    readonly rewrite?: RowRewrite;
    /** A snapshot in the store, whose pages with the same rows are reused, absent for none. */
    readonly base?: DatabaseSnapshot;
}

/** Plan, apply and open a host's databases. */
export const DatabaseHandle = {
    /** Plan a resource's tables toward its desired states without dropping undeclared ones. */
    plan(
        database: DatabaseConnection,
        desired: readonly (readonly TableState[])[],
        id: string,
        purged: readonly string[] = [],
    ): Promise<DatabasePlan> {
        return database.plan({ ...mergeStates(desired), purged, isRetaining: true }, id);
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

    /** Read applied table states beyond declared ones, without replicas or derived tables. */
    async states(
        database: DatabaseConnection,
        declared: readonly Table[] = [],
    ): Promise<TableState[]> {
        // skip declared tables and their multikey entry tables before decoding stored states
        const { namespace } = database.state;
        const skipped = new Set(
            declared.flatMap((table) => [
                table[TABLE].sqlName,
                ...table[TABLE].multikeyIndexes.map((index) => index.table[TABLE].sqlName),
            ]),
        );
        const stored = (await readStored(database, await readTables(database))).filter(
            (row) => !skipped.has(localName(row.table, namespace)),
        );
        const applied = await Promise.all(stored.map((row) => decodeState(database, row)));
        const states = applied.map(({ state }) => localState(state, namespace));
        const derived = new Set(
            states.flatMap(({ multikeyIndexes = [] }) =>
                multikeyIndexes.map((index) => index.entryTable),
            ),
        );

        return states.filter(
            (state) => state.isReplicated !== true && !derived.has(state.table.name),
        );
    },

    /** Describe the tables a database applied beyond declared ones, as code declares them. */
    async applied(database: DatabaseConnection, declared: readonly Table[] = []): Promise<Table[]> {
        const states = await DatabaseHandle.states(database, declared);

        return states.map((state) => Table.describe(state));
    },

    /** Read the position of a database's log, which every write moves. */
    async mark(database: DatabaseConnection): Promise<string> {
        return canonicalize(await database.log.position());
    },

    /** List the tables whose rows a snapshot has. */
    copied(tables: readonly Table[]): Table[] {
        return tables.filter((table) => table[TABLE].restore !== "none");
    },

    /** Copy the rows of the handle's tables at one moment into a store, as stored. */
    snapshot(
        handle: Pick<DatabaseHandle, "database" | "tables">,
        store: Pick<ContentStore, "write" | "fetch">,
        { where, rewrite, base }: DatabaseSnapshotOptions = {},
    ): Promise<Digest> {
        const { environment } = handle.database.state;

        return handle.database.readOnly(async (reader) => {
            // store the pages of each table
            const position = await reader.log.position();
            const writer = new PageWriter(store, environment, base);
            const tables: DatabaseSnapshot["tables"] = {};
            const editions: DatabaseSnapshot["editions"] = {};
            for (const table of DatabaseHandle.copied(handle.tables)) {
                const pages: SnapshotPage[] = [];
                const listed = SnapshotPage.list(reader, table[TABLE].ciphertext, {
                    where: where?.(table),
                    ...(rewrite === undefined ? {} : { rewrite }),
                });
                for await (const page of listed) {
                    pages.push(await writer.write(page));
                }
                tables[table[TABLE].sqlName] = pages;
                editions[table[TABLE].sqlName] = table[TABLE].edition;
            }
            await writer.flush();

            return await DatabaseSnapshot.write(store, { position, tables, editions });
        });
    },

    /**
     * Write what separates a base from a snapshot into the handle's tables.
     *
     * The base is the present rows by default, so that the tables end with the snapshot's.
     */
    async restore(
        handle: Pick<DatabaseHandle, "database" | "tables">,
        digest: Digest,
        store: Pick<ContentStore, "read" | "write" | "fetch">,
        rewrite?: RowRewrite,
        base?: Digest,
    ): Promise<void> {
        const snapshot = await DatabaseSnapshot.read(store, digest);
        await handle.database.transaction(
            async (transaction) => {
                // read the base, or the rows as they are
                const tables = DatabaseHandle.copied(handle.tables);
                const from =
                    base ??
                    (await DatabaseHandle.snapshot({ database: transaction, tables }, store));
                const difference = await DatabaseDifference.of(transaction, tables, {
                    base: await DatabaseSnapshot.read(store, from),
                    snapshot,
                    store,
                    rewrite,
                });

                // write the difference
                await difference.write(transaction);
            },
            { constraints: "deferred" },
        );
    },

    /** Count the rows that a restore of a snapshot changes. */
    async compare(
        handle: Pick<DatabaseHandle, "database" | "tables">,
        digest: Digest,
        store: Pick<ContentStore, "read" | "write" | "fetch">,
    ): Promise<ChangeCount> {
        // compare it with the rows as they are
        const tables = DatabaseHandle.copied(handle.tables);
        const base = await DatabaseHandle.snapshot(handle, store);
        const difference = await DatabaseDifference.of(handle.database, tables, {
            base: await DatabaseSnapshot.read(store, base),
            snapshot: await DatabaseSnapshot.read(store, digest),
            store,
        });

        // add up the tables
        const total = { added: 0, changed: 0, deleted: 0 };
        for (const table of difference.tables.values()) {
            const { added, changed, deleted } = await difference.count(table);
            total.added += added;
            total.changed += changed;
            total.deleted += deleted;
        }

        return total;
    },

    /** Snapshot and restore an opener's databases, each opened for the copy. */
    snapshotter<Provisioned extends Kind<schema.Schema, Provisioning>>(
        opener: Opener<Provisioned, DatabaseHandle> & { readonly environment: PageEnvironment },
    ): Snapshotter<Provisioned> {
        return {
            compare: async (resource, digest, store) => {
                // count every row of a missing database
                if (resource === undefined) {
                    const snapshot = await DatabaseSnapshot.read(store, digest);
                    const { environment } = opener;
                    const added = await DatabaseSnapshot.count(store, snapshot, environment);

                    return { added, changed: 0, deleted: 0 };
                }
                const opened = await opener.open(resource.record, resource.states);

                return await DatabaseHandle.compare(opened, digest, store);
            },
            mark: async (record, desired) =>
                DatabaseHandle.mark((await opener.open(record, desired)).database),
            snapshot: async (record, desired, store) =>
                DatabaseHandle.snapshot(await opener.open(record, desired), store),
            restore: async (record, desired, digest, store, { base }) => {
                const opened = await opener.open(record, desired);
                await DatabaseHandle.restore(opened, digest, store, undefined, base);
            },
        };
    },
};
