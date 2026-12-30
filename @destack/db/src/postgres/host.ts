import type { DatabaseConnection, DatabaseEnvironment } from "../database/connection.ts";
import type { Digest } from "@destack/schema";
import { schema } from "@destack/schema";
import { ResourceRecord, type Snapshotter } from "@destack/resource";
import { DatabaseHandle } from "../database/handle.ts";
import type { DatabasePlan } from "../migration/plan.ts";
import type { DatabaseKind, DatabaseSchema } from "../declare/database.ts";
import { quote } from "../dialect/quote.ts";
import type { DatabaseCluster } from "../provider/provider.ts";
import { sql } from "../sql/index.ts";
import { Table } from "../table/table.ts";
import { connectPostgres } from "./connection.ts";
import { PostgresPool } from "./pool.ts";
import { PostgresConnector } from "./connector.ts";
import type { DatabaseState, TableState } from "../migration/state.ts";

/** Store databases in one PostgreSQL cluster database, one schema per database, over one pool. */
export class PostgresDatabaseHost implements DatabaseCluster {
    /** The provider code of PostgreSQL databases. */
    readonly provider = "postgresql";
    /** The connector to the cluster database, as a role able to create and drop schemas. */
    readonly connector: PostgresConnector;

    /** The machine's clock and randomness, which the databases stamp changes at and draw from. */
    readonly environment: DatabaseEnvironment;
    /** The pool every schema's database runs on, with one connection listening for all. */
    readonly pool: PostgresPool;
    /** The one open connection of each database planned, applied or opened, by reference. */
    readonly #connections = new Map<string, Promise<DatabaseConnection & AsyncDisposable>>();

    /** Store databases in the cluster a PostgreSQL URL selects, in the machine's environment. */
    constructor(cluster: URL, environment: DatabaseEnvironment) {
        // connect to the cluster, and keep the pool's connections until the host closes
        this.connector = new PostgresConnector(cluster);
        this.environment = environment;
        this.pool = new PostgresPool(cluster.href, environment);
        this.pool.use();
    }

    /** Close the pool at the end of the host's scope. */
    [Symbol.asyncDispose](): Promise<void> {
        return this.close();
    }

    /** Close every database's connection, then the pool. */
    async close(): Promise<void> {
        const references = [...this.#connections.keys()];
        await Promise.all(references.map((reference) => this.#close(reference)));
        await this.pool.end();
    }

    /** Create the database's schema for the resource. */
    async provision(record: ResourceRecord<typeof DatabaseKind>): Promise<{ reference: string }> {
        // create the schema
        const reference = this.reference(record.scope, record.id);
        await this.create(reference);

        return { reference };
    }

    /** Name the database of an identifier in a scope: its schema, named by the identifier. */
    reference(_scope: string, id: string): string {
        return id;
    }

    /** Report whether a database schema exists in the cluster. */
    async exists(reference: string): Promise<boolean> {
        await using connection = await this.connect("public");
        const rows = await connection.execute(
            sql`SELECT 1 AS found FROM pg_namespace WHERE nspname = ${reference}`,
            schema.object({ found: schema.number() }),
        );

        return rows.length > 0;
    }

    /** List the scopes whose own schema the cluster keeps, by a prefix of their identifiers. */
    scopes(prefix: string): Promise<string[]> {
        return this.schemas(prefix);
    }

    /** Create an empty database schema unless it exists. */
    async create(reference: string): Promise<void> {
        await using connection = await this.connect(reference);
        await connection.executeScript(
            `CREATE SCHEMA IF NOT EXISTS ${quote(reference)}`,
            new Set(),
        );
    }

    /** List the schemas of the cluster whose names start with a prefix, by name. */
    async schemas(prefix: string): Promise<string[]> {
        // read the names from the catalog through the public schema
        await using connection = await this.connect("public");
        const rows = await connection.execute(
            sql`SELECT nspname AS name FROM pg_namespace WHERE starts_with(nspname, ${prefix}) ORDER BY nspname`,
            schema.object({ name: schema.string() }),
        );

        return rows.map((row) => row.name);
    }

    /** Count a database's bytes: its schema's tables with their indexes and TOAST. */
    async bytes(reference: string): Promise<number> {
        // sum the total size of each table in the schema, refusing a missing schema
        await using connection = await this.connect(reference);
        const [row] = await connection.execute(
            sql`SELECT coalesce(sum(pg_total_relation_size(oid)), 0)::float8 AS bytes FROM pg_class WHERE relnamespace = ${reference}::regnamespace AND relkind = 'r'`,
            schema.object({ bytes: schema.number().int().nonnegative() }),
        );
        if (row === undefined) {
            throw new TypeError("the size sum returned no row");
        }

        return row.bytes;
    }

    /** Drop the database's schema with its contents. */
    async destroy(record: ResourceRecord<typeof DatabaseKind>): Promise<void> {
        await this.drop(ResourceRecord.reference(record));
    }

    /** Drop a database's schema with its contents. */
    async drop(reference: string): Promise<void> {
        // close the database's connection, then drop its schema on a connection of the drop's own
        await this.#close(reference);
        await using connection = await this.connect(reference);
        await connection.executeScript(`DROP SCHEMA ${quote(reference)} CASCADE`, new Set());
    }

    /** Diff the applied state against the desired states. */
    async plan(
        record: ResourceRecord<typeof DatabaseKind>,
        desired: readonly DatabaseState[],
    ): Promise<DatabasePlan> {
        const database = await this.#connection(ResourceRecord.reference(record));

        return await DatabaseHandle.plan(
            database,
            PostgresDatabaseHost.#states(desired),
            record.id,
        );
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
            PostgresDatabaseHost.#states(desired),
            record.id,
            record.scope,
        );
    }

    /** Read a database's one connection, opening it on first use, again after a failed open. */
    #connection(reference: string): Promise<DatabaseConnection & AsyncDisposable> {
        // open a database not opened yet, forgetting an open that fails
        let connection = this.#connections.get(reference);
        if (connection === undefined) {
            connection = this.connect(reference);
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

    /** Take the desired states' PostgreSQL tables. */
    static #states(desired: readonly DatabaseState[]): (readonly TableState[])[] {
        return desired.map((state) => state.tables.postgresql);
    }

    /** Connect to one schema of the cluster on the shared pool. */
    connect(reference: string, tables: DatabaseSchema | readonly Table[] = []) {
        return connectPostgres(this.pool, tables, {
            environment: this.environment,
            schema: reference,
        });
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
