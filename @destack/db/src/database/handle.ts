import { type Digest, present, type schema } from "@destack/schema";
import type { Opener, Snapshotter, ContentStore } from "@destack/resource";
import type { DatabaseConnection } from "./connection.ts";
import { mergeStates } from "../migration/merge.ts";
import type { TableState } from "../migration/state.ts";
import type { DatabasePlan } from "../migration/plan.ts";
import type { SQLWrapper } from "../sql/index.ts";
import { TABLE, Table } from "../table/table.ts";
import { DatabaseError } from "../error/error.ts";
import type { Kind, Provisioning } from "@destack/package";
import { PageWriter, type RowRewrite, SnapshotManifest, SnapshotPage } from "./page.ts";
import { DatabaseRestore, type RestoreOptions } from "./restore.ts";

/** Which rows a snapshot copies, and how. */
export interface SnapshotOptions {
    /** Rewrite each copied row, such as wrapping its host-bound values. */
    readonly rewrite?: RowRewrite;
    /** Select a table's rows to copy, every row when absent. */
    readonly where?: (table: Table) => SQLWrapper | undefined;
}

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

    /** List the tables a database applied, apart from replicas of another database's. */
    async applied(database: DatabaseConnection): Promise<Table[]> {
        const applied = await DatabaseRestore.applied(database);

        return [...applied.values()].flatMap(({ state }) =>
            state.isReplicated === true ? [] : [Table.describe(state)],
        );
    },

    /** List the tables whose rows a snapshot has. */
    copied(tables: readonly Table[]): Table[] {
        return tables.filter((table) => table[TABLE].snapshot !== "none");
    },

    /** Copy the rows of the handle's tables at one moment into a store, as stored. */
    snapshot(
        handle: Pick<DatabaseHandle, "database" | "tables">,
        store: Pick<ContentStore, "write" | "fetch">,
        options: SnapshotOptions = {},
    ): Promise<Digest> {
        const { rewrite, where } = options;
        const { environment } = handle.database.state;

        return handle.database.readOnly(async (reader) => {
            // read the applied state of each table, whose encrypted values stay encrypted
            const position = await reader.log.position();
            const applied = await DatabaseRestore.applied(reader);
            const derived = DatabaseRestore.derived(
                [...applied.values()].map(({ state }) => state),
            );

            // store each table's pages, none of a table that triggers fill
            const writer = new PageWriter(store, environment);
            const tables: SnapshotManifest["tables"] = {};
            for (const table of DatabaseHandle.copied(handle.tables)) {
                const name = table[TABLE].sqlName;
                const { manager, state } = present(applied.get(name), `the state of '${name}'`);
                const pages: SnapshotPage[] = [];
                if (!derived.has(name)) {
                    const listed = SnapshotPage.list(reader, Table.describe(state), {
                        where: where?.(table),
                        ...(rewrite === undefined
                            ? {}
                            : { rewrite: (_described, row) => rewrite(table, row) }),
                    });
                    for await (const page of listed) {
                        pages.push(await writer.write(page));
                    }
                }
                tables[name] = { manager, state, pages };
            }
            await writer.flush();

            return await SnapshotManifest.write(store, { position, tables });
        });
    },

    /** Restore a snapshot's rows into the handle's tables, writing only the rows that differ. */
    async restore(
        handle: Pick<DatabaseHandle, "database" | "tables">,
        digest: Digest,
        store: Pick<ContentStore, "read">,
        options: RestoreOptions = {},
    ): Promise<void> {
        // read the snapshot, and retain what the connection knows of its tables
        const manifest = await SnapshotManifest.read(store, digest);
        const { state } = handle.database;
        const triggers = state.triggerLog?.snapshot();
        const declared = [...state.tables];
        const names = DatabaseHandle.copied(handle.tables)
            .filter(
                ({ [TABLE]: { snapshot, sqlName } }) =>
                    // leave the rows as they are that a file of the space lacks
                    snapshot === "rows" || manifest.tables[sqlName] !== undefined,
            )
            .map((table) => table[TABLE].sqlName);
        const reset = () => {
            state.undeclare(state.tables.map((table) => table[TABLE].sqlName));
            state.declare(declared);
            if (triggers !== undefined) {
                state.triggerLog?.restore(triggers);
            }
        };

        // refuse a table whose rows the snapshot does not have, as each would go
        const lacking = names.find((name) => manifest.tables[name] === undefined);
        if (lacking !== undefined) {
            throw DatabaseError.of(
                "MIGRATION_BROKEN",
                `cannot restore table '${lacking}': the snapshot lacks it`,
            );
        }

        // restore in one transaction that checks references at its commit
        let attempts = 0;
        try {
            await handle.database.transaction(
                async (transaction) => {
                    // write the rows, from the start at each attempt
                    if (attempts > 0) {
                        reset();
                    }
                    attempts += 1;
                    await new DatabaseRestore(transaction, manifest, store, options).run(names);

                    // write what belongs with its rows
                    await options.after?.(transaction);
                },
                { constraints: "deferred" },
            );
        } catch (error) {
            reset();
            throw error;
        }
    },

    /** Snapshot and restore an opener's databases, each opened for the copy. */
    snapshotter<Provisioned extends Kind<schema.Schema, Provisioning>>(
        opener: Opener<Provisioned, DatabaseHandle>,
    ): Snapshotter<Provisioned> {
        return {
            snapshot: async (record, desired, store) =>
                DatabaseHandle.snapshot(await opener.open(record, desired), store),
            restore: async (record, desired, digest, store, _recipient, base) => {
                // fetch the pages the base lacks, as a transaction must not wait for another host
                await SnapshotManifest.fetch(store, digest, base);

                // restore them
                const opened = await opener.open(record, desired);
                await DatabaseHandle.restore(
                    opened,
                    digest,
                    store,
                    base === undefined ? {} : { base },
                );
            },
        };
    },
};
