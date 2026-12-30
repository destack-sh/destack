/// <reference types="bun" />
import { basename, dirname } from "node:path";
import { Database } from "bun:sqlite";
import { Clock } from "@destack/environment";
import { present } from "@destack/schema";
import { TelemetryScope } from "@destack/telemetry";
import type * as declaration from "../../declare/database.ts";
import type { Table } from "../../table/table.ts";
import {
    SqliteDatabase,
    type SqliteCheckpoint,
    type SqliteConnectOptions,
    type SqliteImageOptions,
    type SqliteSynchronous,
} from "../database.ts";
import { BunClient } from "./client.ts";
import type { Model } from "../../query/model.ts";

/** The wait for another process's write lock in milliseconds, far above a write's few. */
const BUSY_TIMEOUT_MILLISECONDS = 5000;

/** The bytes of a file read through memory maps: 128 MiB, as Rails 8 sets SQLite. */
const MMAP_BYTES = 134_217_728;

/** The bytes the WAL file truncates to after a checkpoint: 64 MiB, as Rails 8 sets SQLite. */
const JOURNAL_LIMIT_BYTES = 67_108_864;

/** The pages a connection caches: 2000, as Rails 8 sets SQLite, about 8 MB at 4 KiB pages. */
const CACHED_PAGES = 2000;

/** The pragmas a file's connection sets after its schema, in order, by name and value. */
const PRAGMAS = [
    ["journal_mode", "WAL"],
    ["foreign_keys", "ON"],
    ["legacy_alter_table", "OFF"],
    ["mmap_size", String(MMAP_BYTES)],
    ["journal_size_limit", String(JOURNAL_LIMIT_BYTES)],
    ["cache_size", String(CACHED_PAGES)],
    ["temp_store", "MEMORY"],
] as const;

/** The pragmas of each way to sync: `fullfsync` empties the disk's cache on macOS. */
const SYNCHRONOUS_PRAGMAS = {
    full: [
        ["synchronous", "FULL"],
        ["fullfsync", "ON"],
    ],
    normal: [["synchronous", "NORMAL"]],
} as const satisfies Record<SqliteSynchronous, readonly (readonly [string, string])[]>;

/** Open a SQLite database file or `:memory:`, in its span. */
export function connectBunSqlite<
    Models extends Readonly<Record<string, Model>> = Readonly<Record<string, Model>>,
>(
    connection: string | Database,
    tables: declaration.DatabaseSchema<Models> | readonly Table[],
    options: SqliteConnectOptions & SqliteImageOptions<BunClient>,
): Promise<SqliteDatabase<BunClient, Models>> {
    return TelemetryScope.of(import.meta.destack.package, options.environment.telemetry).span(
        "destack.database.connect",
        {},
        () => connect(connection, tables, options.synchronous ?? "full", options),
    );
}

/** Open a SQLite database file or take an open one, configuring a file's connection. */
async function connect<Models extends Readonly<Record<string, Model>>>(
    connection: string | Database,
    tables: declaration.DatabaseSchema<Models> | readonly Table[],
    synchronous: SqliteSynchronous,
    options: SqliteConnectOptions & SqliteImageOptions<BunClient>,
): Promise<SqliteDatabase<BunClient, Models>> {
    // open the file, or take the database given
    const database = typeof connection === "string" ? new Database(connection) : connection;

    try {
        // configure connections opened here
        if (typeof connection === "string") {
            await configure(database, connection, synchronous, options);
        }

        // read the database's name from its file, or memory for an in-memory one
        const name = database.filename === ":memory:" ? "memory" : basename(database.filename);

        // connect to the database's other connections on the given channels, or to none as the only writer
        return new SqliteDatabase(
            new BunClient(
                database,
                options.environment,
                typeof connection === "string"
                    ? {
                          synchronous,
                          apply: (opened) => applyPragmas(opened, synchronous, options.checkpoint),
                      }
                    : undefined,
            ),
            tables,
            "embedded",
            "writer",
            { ...options, name },
        );
    } catch (error) {
        // release only connections opened by this call
        if (typeof connection === "string") {
            database.close();
        }

        throw error;
    }
}

/** Apply a file connection's busy timeout and pragmas. */
function applyPragmas(
    database: Database,
    synchronous: SqliteSynchronous,
    checkpoint?: SqliteCheckpoint,
): void {
    database.run(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MILLISECONDS}`);
    for (const [name, value] of pragmasOf(synchronous, checkpoint)) {
        database.run(`PRAGMA ${name} = ${value}`);
    }
}

/** List the pragmas a file connection sets for its sync and checkpoint modes. */
function pragmasOf(
    synchronous: SqliteSynchronous,
    checkpoint: SqliteCheckpoint = "automatic",
): readonly (readonly [string, string])[] {
    return [
        ...PRAGMAS,
        ...SYNCHRONOUS_PRAGMAS[synchronous],
        ...(checkpoint === "manual" ? ([["wal_autocheckpoint", "0"]] as const) : []),
    ];
}

/** Parse a file connection's schema and set its pragmas in a span, timing each. */
function configure(
    database: Database,
    path: string,
    synchronous: SqliteSynchronous,
    options: SqliteConnectOptions,
): Promise<void> {
    // trace the file by its name, its folder's scope and how it syncs
    const attributes = {
        "db.namespace": basename(path),
        "destack.database.scope": basename(dirname(path)),
        "destack.database.synchronous": synchronous,
    };

    return TelemetryScope.of(import.meta.destack.package, options.environment.telemetry).span(
        "destack.database.configure",
        attributes,
        (span) => {
            // apply pragmas directly when tracing is not recording, skipping schema and page scans
            if (!span.isRecording()) {
                applyPragmas(database, synchronous, options.checkpoint);

                return;
            }

            // wait for other connections' locks, then parse the file's schema as a first read does
            const started = Clock.monotonic.now();
            database.run(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MILLISECONDS}`);
            const schema = database.query<{ entries: number }, []>(
                "SELECT count(*) AS entries FROM sqlite_schema",
            );
            span.setAttribute("destack.database.schema", present(schema.get(), "schema").entries);
            span.setAttribute("destack.database.schema.busy", Clock.monotonic.now() - started);

            // set each pragma, recording the milliseconds the thread blocked in it
            for (const [name, value] of pragmasOf(synchronous, options.checkpoint)) {
                const before = Clock.monotonic.now();
                database.run(`PRAGMA ${name} = ${value}`);
                span.setAttribute(
                    `destack.database.pragma.${name}`,
                    Clock.monotonic.now() - before,
                );
            }

            // record the milliseconds the thread blocked in the schema and the pragmas
            span.setAttribute("destack.database.busy", Clock.monotonic.now() - started);

            // record the file's bytes, which the first access reads
            const pages = database.query<{ bytes: number }, []>(
                "SELECT page_count * page_size AS bytes FROM pragma_page_count, pragma_page_size",
            );
            span.setAttribute("destack.database.bytes", present(pages.get(), "page count").bytes);
        },
    );
}
