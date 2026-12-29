import { type Environment, FileSystemError } from "@destack/environment";
import { createDurably } from "@destack/environment/bun";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { Digest } from "@destack/schema";
import { TelemetryScope } from "@destack/telemetry";
import { ResourceRecord, type Snapshotter } from "@destack/resource";
import { openBunSqlite } from "./sqlite.ts";
import type { SqliteCheckpoint } from "../database.ts";
import type { DatabaseKind, DatabaseSchema } from "../../declare/database.ts";
import type { DatabaseCluster } from "../../provider/provider.ts";
import { DatabaseHandle } from "../../database/handle.ts";
import type { DatabasePlan } from "../../migration/plan.ts";
import { Table } from "../../table/table.ts";
import type { DatabaseState, TableState } from "../../migration/state.ts";
import type { DatabaseConnection } from "../../database/connection.ts";

/** Store databases as SQLite files below a directory, one folder per space. */
export class SqliteDatabaseHost implements DatabaseCluster {
    /** The provider code of SQLite files. */
    readonly provider: string = "sqlite";
    /** The directory URL with a folder per space. */
    readonly root: URL;
    /** The machine's environment the databases run in, with its files and servers. */
    readonly environment: Environment<"files" | "server">;
    /** The one open connection of each database planned, applied or opened, by reference. */
    readonly #connections = new Map<string, Promise<DatabaseConnection & AsyncDisposable>>();
    /** The migrated SQLite templates by migration stamp, which empty databases copy. */
    readonly #images: Map<string, Promise<Uint8Array>>;
    /** Whether opened writer connections checkpoint automatically or leave checkpoints manual. */
    readonly #checkpoint: SqliteCheckpoint | undefined;

    /** Store databases below a file directory URL, in the machine's environment. */
    constructor(
        root: URL,
        environment: Environment<"files" | "server">,
        images: Map<string, Promise<Uint8Array>> = new Map(),
        checkpoint?: SqliteCheckpoint,
    ) {
        // require a directory URL
        if (root.protocol !== "file:" || !root.pathname.endsWith("/")) {
            throw new TypeError(
                `sqlite database root must be a file directory URL: '${root.href}'`,
            );
        }
        this.root = root;
        this.environment = environment;
        this.#images = images;
        this.#checkpoint = checkpoint;
    }

    /** Resolve a database's reference below the root to its file's URL. */
    readonly resolve = (reference: string): string => {
        // reject empty, absolute, backslash, NUL, query, fragment, or traversal references
        if (
            reference.length === 0 ||
            reference.includes("\0") ||
            reference.includes("\\") ||
            reference.includes("?") ||
            reference.includes("#") ||
            reference.startsWith("/") ||
            /^[a-zA-Z][a-zA-Z0-9+.-]*:/u.test(reference)
        ) {
            throw new RangeError(`sqlite database reference is invalid: '${reference}'`);
        }

        // verify the resolved URL stays strictly below the root directory
        const resolved = new URL(reference, this.root);
        if (
            resolved.protocol !== "file:" ||
            !resolved.href.startsWith(this.root.href) ||
            resolved.href === this.root.href
        ) {
            throw new RangeError(`sqlite database reference escapes root: '${reference}'`);
        }

        return resolved.href;
    };

    /** Create a scope's database as a file below the root. */
    async provision(record: ResourceRecord<typeof DatabaseKind>): Promise<{ reference: string }> {
        // create the file in the scope's folder
        const reference = this.reference(record.scope, record.id);
        await this.create(reference);

        return { reference };
    }

    /** Name the database of an identifier in a scope: its file in the scope's folder. */
    reference(scope: string, id: string): string {
        return `${scope}/${id}.db`;
    }

    /** Report whether a database file exists below the root. */
    exists(reference: string): Promise<boolean> {
        return this.environment.files.exists(fileURLToPath(this.resolve(reference)));
    }

    /** Create an empty database file unless it exists, with its folder. */
    create(reference: string): Promise<void> {
        // create it in its span
        return TelemetryScope.of(import.meta.destack.package, this.environment.telemetry).span(
            "destack.database.create",
            {},
            () => this.#create(reference),
        );
    }

    /** Make a database's folder and its file, empty unless it exists, which SQLite reads as new. */
    async #create(reference: string): Promise<void> {
        // make the folder, then the file without a connection, which its first connection sets up
        const { files } = this.environment;
        const file = fileURLToPath(this.resolve(reference));
        await createDurably(dirname(file), files);
        await using _created = await files.open(file, {
            write: true,
            create: true,
        });
    }

    /** Connect to a database's file at its resolved reference, with a schema or some tables. */
    connect(
        reference: string,
        tables: DatabaseSchema | readonly Table[],
    ): Promise<DatabaseConnection & AsyncDisposable & { readonly close: () => Promise<void> }> {
        return openBunSqlite(
            { reference: this.resolve(reference) },
            tables,
            this.environment,
            this.#images,
            this.#checkpoint,
        );
    }

    /** List the scopes whose own database file the root keeps, by a prefix of their identifiers. */
    async scopes(prefix: string): Promise<string[]> {
        // take each folder of the prefix holding its scope's own file
        const { files } = this.environment;
        const root = fileURLToPath(this.root);
        const entries = (await files.exists(root)) ? await files.readDirectory(root) : [];
        const named = entries.map((entry) => entry.name).filter((name) => name.startsWith(prefix));
        const kept = await Promise.all(
            named.map(async (scope) =>
                (await files.exists(fileURLToPath(this.resolve(this.reference(scope, scope)))))
                    ? [scope]
                    : [],
            ),
        );

        return kept.flat().toSorted((left, right) => left.localeCompare(right));
    }

    /** Count a database's bytes: its file and write-ahead log, if a checkpoint left one. */
    async bytes(reference: string): Promise<number> {
        // read the file's size, and its log's
        const { files } = this.environment;
        const path = fileURLToPath(this.resolve(reference));
        const file = await files.stat(path);
        const log = await files.stat(`${path}-wal`).catch((error: unknown) => {
            // count no log once a checkpoint removed it
            if (FileSystemError.is(error, "FILE_NOT_FOUND")) {
                return { size: 0 };
            }

            throw error;
        });

        return file.size + log.size;
    }

    /** Close every database's connection. */
    async [Symbol.asyncDispose](): Promise<void> {
        const references = [...this.#connections.keys()];
        await Promise.all(references.map((reference) => this.#close(reference)));
    }

    /** Remove the database's file with its WAL and shared memory. */
    async destroy(record: ResourceRecord<typeof DatabaseKind>): Promise<void> {
        await this.drop(ResourceRecord.reference(record));
    }

    /** Remove a database's file with its WAL and shared memory. */
    async drop(reference: string): Promise<void> {
        // close the database's connection, then remove its files
        await this.#close(reference);
        const path = fileURLToPath(this.resolve(reference));
        const { files } = this.environment;
        for (const suffix of ["", "-wal", "-shm"]) {
            await files.remove(`${path}${suffix}`, { force: true });
        }
    }

    /** Diff the applied state against the desired states. */
    async plan(
        record: ResourceRecord<typeof DatabaseKind>,
        desired: readonly DatabaseState[],
    ): Promise<DatabasePlan> {
        const database = await this.#connection(ResourceRecord.reference(record));

        return await DatabaseHandle.plan(database, SqliteDatabaseHost.#states(desired), record.id);
    }

    /** Apply a plan, refusing a stale plan. */
    async apply(
        record: ResourceRecord<typeof DatabaseKind>,
        _desired: readonly DatabaseState[],
        plan: DatabasePlan,
    ): Promise<void> {
        const database = await this.#connection(ResourceRecord.reference(record));
        await database.apply(plan, record.id, record.scope);
    }

    /** Open the tables of the desired states on the database's connection. */
    async open(
        record: ResourceRecord<typeof DatabaseKind>,
        desired: readonly DatabaseState[],
    ): Promise<DatabaseHandle> {
        const database = await this.#connection(ResourceRecord.reference(record));

        return DatabaseHandle.open(
            database,
            SqliteDatabaseHost.#states(desired),
            record.id,
            record.scope,
        );
    }

    /** Read a database's one connection, opening it on first use, again after a failed open. */
    #connection(reference: string): Promise<DatabaseConnection & AsyncDisposable> {
        // open a database not opened yet, forgetting an open that fails
        let connection = this.#connections.get(reference);
        if (connection === undefined) {
            connection = this.connect(reference, []);
            this.#connections.set(reference, connection);
            connection.catch(() => this.#connections.delete(reference));
        }

        return connection;
    }

    /** Close and forget a database's connection. */
    async #close(reference: string): Promise<void> {
        const connection = this.#connections.get(reference);
        this.#connections.delete(reference);
        await (await connection)?.[Symbol.asyncDispose]();
    }

    /** Take the desired states' SQLite tables. */
    static #states(desired: readonly DatabaseState[]): (readonly TableState[])[] {
        return desired.map((state) => state.tables.sqlite);
    }

    /** Read a mark of a database's content, another one after each write to it. */
    mark(...content: Parameters<Snapshotter<typeof DatabaseKind>["mark"]>): Promise<string> {
        return DatabaseHandle.snapshotter(this).mark(...content);
    }

    /** Copy a database's rows into a store as content-addressed pages, returning the digest. */
    snapshot(...copy: Parameters<Snapshotter<typeof DatabaseKind>["snapshot"]>): Promise<Digest> {
        return DatabaseHandle.snapshotter(this).snapshot(...copy);
    }

    /** Count the rows that a restore of a copy changes, all of them for a missing database. */
    compare(
        ...copy: Parameters<Snapshotter<typeof DatabaseKind>["compare"]>
    ): ReturnType<Snapshotter<typeof DatabaseKind>["compare"]> {
        return DatabaseHandle.snapshotter(this).compare(...copy);
    }

    /** Restore a copy's rows into a database, onto a base copy it already has when given. */
    restore(...copy: Parameters<Snapshotter<typeof DatabaseKind>["restore"]>): Promise<void> {
        return DatabaseHandle.snapshotter(this).restore(...copy);
    }
}
