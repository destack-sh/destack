import type { DatabaseEnvironment } from "../database/connection.ts";
import type { SqliteConnectionClient, SqliteFileClient, SqliteImageClient } from "./client.ts";
import {
    DatabaseConnectionState,
    DatabaseConnection,
    requireDistinct,
    type DatabaseConnectionRole,
    type Locality,
} from "../database/connection.ts";
import type { Channel } from "../channel/channel.ts";
import { sql } from "../sql/index.ts";
import { DatabaseDriver } from "../database/driver.ts";
import { SqliteSession } from "../database/session.ts";
import type * as declaration from "../declare/database.ts";
import type { Table } from "../table/table.ts";
import type { LogDurability } from "../log/schema.ts";
import { Relations } from "../query/relation.ts";
import type { Model } from "../query/model.ts";

/** A SQLite database with a separate connection. */
export class SqliteDatabase<
    Client extends SqliteConnectionClient = SqliteConnectionClient,
    Models extends Readonly<Record<string, Model>> = Readonly<Record<string, Model>>,
> extends DatabaseConnection<Models> {
    /** The SQLite connection client. */
    readonly $client: Client;
    /** The images of migrated templates by migration stamp, which an empty database copies. */
    readonly #images: Map<string, Promise<Uint8Array>> | undefined;

    /** Bind tables to a SQLite connection, within a shared store's namespace when given. */
    constructor(
        client: Client,
        tables: declaration.DatabaseSchema<Models> | readonly Table[],
        locality: Locality,
        role: DatabaseConnectionRole,
        options: SqliteConnectOptions & {
            readonly namespace?: string;
            readonly name: string;
        } & SqliteImageOptions<Client>,
    ) {
        // declare the distinct tables
        const declared = "tables" in tables ? tables.tables : [...new Set(tables)];
        requireDistinct(declared, "sqlite");
        super(
            new DatabaseDriver(
                new SqliteSession(client, options.environment.scheduler),
                new DatabaseConnectionState({
                    locality,
                    role,
                    openChannel: options.openChannel,
                    environment: options.environment,
                    announcer: "connection",
                    tables: declared,
                    dialect: "sqlite",
                    triggers: client.triggers ?? "lazy",
                    ...(options.log === undefined ? {} : { log: options.log }),
                    replicated: "tables" in tables ? tables.replicated : new Set(),
                    name: options.name,
                    ...(options.namespace === undefined ? {} : { namespace: options.namespace }),
                }),
            ),
            declared,
            "tables" in tables ? tables.relations : new Relations<Models>(),
        );
        this.$client = client;
        this.#images = options.images;
    }

    /** Copy a stamp's migrated template into the empty database, migrating it once on a miss. */
    override async copyTemplate(
        stamp: () => Promise<string>,
        migrate: (template: DatabaseConnection) => Promise<void>,
    ): Promise<boolean> {
        // migrate without images
        const images = this.#images;
        if (images === undefined) {
            return false;
        }

        // refuse images beside a client that cannot read them
        const client: SqliteConnectionClient = this.$client;
        if (!isImageClient(client)) {
            throw new TypeError(
                `cannot copy a template into '${this.state.name}': its client reads no images`,
            );
        }

        // leave a database with any table, read without virtual tables, which SQLite's deserialize breaks
        const [table] = await this.all(sql`SELECT name FROM sqlite_schema LIMIT 1`);
        if (table !== undefined) {
            return false;
        }

        // read the stamp's image, migrated once, then replace the database with it
        const stamped = await stamp();
        let image = images.get(stamped);
        if (image === undefined) {
            image = SqliteDatabase.#template(
                client,
                migrate,
                this.state.environment,
                this.state.log,
            );
            images.set(stamped, image);
            image.catch(() => images.delete(stamped));
        }
        await client.deserialize(await image);

        return true;
    }

    /** Migrate a template in an empty database, read as an image. */
    static async #template(
        client: SqliteImageClient,
        migrate: (template: DatabaseConnection) => Promise<void>,
        environment: DatabaseEnvironment,
        log: LogDurability,
    ): Promise<Uint8Array> {
        // open the template in an empty database beside it
        const empty = await client.empty(environment);
        await using template = new SqliteDatabase(empty, [], "embedded", "writer", {
            environment,
            name: "template",
            log,
        });
        await migrate(template);

        return await empty.serialize();
    }

    /** Read a file at one moment on a connection of its own, which no writer waits for. */
    override async readOnly<Value>(
        operation: (reader: DatabaseConnection) => Promise<Value>,
    ): Promise<Value> {
        // read in a transaction's own state, in memory, or beside a log only this connection has
        const { environment, namespace, name, log } = this.state;
        const isShared = this.driver.transaction === undefined && log === "durable";
        const client: SqliteConnectionClient = this.$client;
        const reading = isShared && isFileClient(client) ? client.reader() : undefined;
        if (reading === undefined) {
            return await super.readOnly(operation);
        }

        // read on a connection closed after it
        await using reader = new SqliteDatabase(reading, this.tables, "embedded", "reader", {
            environment,
            name,
            ...(namespace === undefined ? {} : { namespace }),
        });

        return await reader.transaction(operation, { isReadOnly: true });
    }

    /** Close the database when its owner's scope ends. */
    [Symbol.asyncDispose](): Promise<void> {
        return this.close();
    }

    /** Close the physical database. */
    close(): Promise<void> {
        return this.state.close(() => this.$client.close());
    }
}

/** The images of migrated templates by stamp, for an image client only. */
export type SqliteImageOptions<Client extends SqliteConnectionClient> =
    Client extends SqliteImageClient
        ? { readonly images?: Map<string, Promise<Uint8Array>> }
        : { readonly images?: never };

/**
 * How a SQLite file syncs its commits, as its `synchronous` pragma.
 *
 * `full` writes each commit to the device before it returns, for a file that is the only copy.
 * That is one fdatasync a commit: 40 commits a second take 1.3% of a volume's 3,000 IOPS.
 * `normal` syncs at checkpoints alone, so a power cut loses the last commits of a file that
 * can be made again.
 */
export type SqliteSynchronous = "full" | "normal";

/** Whether SQLite checkpoints the WAL automatically or an external copy owns checkpoints. */
export type SqliteCheckpoint = "automatic" | "manual";

/** The options of a SQLite connection. */
export interface SqliteConnectOptions {
    /** How the file syncs its commits, `full` by default. */
    readonly synchronous?: SqliteSynchronous;
    /** Open a channel of a name to the database's other connections, absent for a sole writer. */
    readonly openChannel?: (name: string) => Channel<unknown>;
    /** Whether the database keeps its change log on disk or in session-scoped memory. */
    readonly log?: LogDurability;
    /** Whether SQLite checkpoints the WAL automatically or an external copy owns checkpoints. */
    readonly checkpoint?: SqliteCheckpoint;
    /** The clock, randomness, crypto and telemetry the connection runs on. */
    readonly environment: DatabaseEnvironment;
}

/** Check whether a client reads and replaces its database as one image. */
function isImageClient(client: SqliteConnectionClient): client is SqliteImageClient {
    return "deserialize" in client;
}

/** Check whether a client opens its file for reading beside it. */
function isFileClient(client: SqliteConnectionClient): client is SqliteFileClient {
    return "reader" in client;
}
