import { schema, type JsonValue } from "@destack/schema";
import type { Dialect } from "../dialect/dialect.ts";
import { DatabaseError } from "../error/error.ts";
import { LogColumn, Watermark } from "./position.ts";

/** One entry of the change log: a transaction's begin, a row change, or its commit. */
export type LogEntry = LogTransaction | LogChange | LogCommit;

/** A transaction's begin entry: its actor, watermarks, caller and request. */
export interface LogTransaction {
    /** The entry kind. */
    readonly kind: "begin";
    /** The entry's sequence. */
    readonly sequence: number | null;
    /** The committing transaction. */
    readonly transaction: string | null;
    /** The writer recorded on the transaction, null when unattributed. */
    readonly actor: JsonValue | null;
    /** The watermarks the transaction follows. */
    readonly after: readonly Watermark[];
    /** The caller recorded for replay, null without a recorded request. */
    readonly caller: string | null;
    /** The request recorded for replay, null without a recorded request. */
    readonly request: string | null;
    /** The recorded results for replay, null without a recorded request. */
    readonly results: readonly JsonValue[] | null;
    /** The recorded steps of the request's calls, null without a recorded request. */
    readonly steps: readonly JsonValue[] | null;
    /** The change time. */
    readonly changedAt: number;
}

/** One committed change as the log stores it. */
export interface LogChange {
    /** The entry kind. */
    readonly kind: "change";
    /** The entry's sequence, null for PostgreSQL's open transaction until it commits. */
    readonly sequence: number | null;
    /** The committing transaction. */
    readonly transaction: string | null;
    /** The changed table's SQL name. */
    readonly table: string;
    /** The encoded primary key, in key order. */
    readonly key: readonly unknown[];
    /** Insert, update or delete. */
    readonly operation: "insert" | "update" | "delete";
    /** The encoded row by column name, which its columns decode. */
    readonly row: Readonly<Record<string, unknown>>;
    /** The values an update changed, before it, by column name. */
    readonly previous: Readonly<Record<string, unknown>> | null;
    /** The changed row's scope. */
    readonly scope: string;
    /** The change time. */
    readonly changedAt: number;
}

/** A transaction's commit entry. */
export interface LogCommit {
    /** The entry kind. */
    readonly kind: "commit";
    /** The entry's sequence. */
    readonly sequence: number | null;
    /** The committing transaction. */
    readonly transaction: string | null;
    /** The change time. */
    readonly changedAt: number;
}

/** The log's entries. */
export const LogEntry = {
    /** Read any entry by its kind column. */
    read(row: Readonly<Record<string, unknown>>, dialect: Dialect): LogEntry {
        const kind = row["kind"];
        if (kind === "begin") {
            return LogEntry.readTransaction(row, dialect);
        } else if (kind === "change") {
            return LogEntry.readChange(row, dialect);
        } else if (kind === "commit") {
            return {
                kind: "commit",
                sequence: LogColumn.nullableInteger(row["sequence"]),
                transaction: LogColumn.nullableText(row["transaction"]),
                changedAt: LogColumn.integer(row["changed_at"]),
            };
        }
        throw DatabaseError.of("QUERY_BROKEN", `expected a log entry kind, got '${String(kind)}'`);
    },

    /** Read a transaction's begin entry by its columns' driver types. */
    readTransaction(row: Readonly<Record<string, unknown>>, dialect: Dialect): LogTransaction {
        // read optional json fields from driver types
        const actor = row["actor"] ?? null;
        const after = row["after"] ?? null;
        const results = row["results"] ?? null;
        const steps = row["steps"] ?? null;
        const changedAt = row["changed_at"];

        return {
            kind: "begin",
            sequence:
                row["sequence"] === undefined ? null : LogColumn.nullableInteger(row["sequence"]),
            transaction:
                row["transaction"] === undefined
                    ? null
                    : LogColumn.nullableText(row["transaction"]),
            actor:
                actor === null
                    ? null
                    : schema.json().parse(typeof actor === "string" ? JSON.parse(actor) : actor),
            after:
                after === null
                    ? []
                    : schema
                          .array(Watermark)
                          .parse(typeof after === "string" ? JSON.parse(after) : after),
            caller: row["caller"] === undefined ? null : LogColumn.nullableText(row["caller"]),
            request: row["request"] === undefined ? null : LogColumn.nullableText(row["request"]),
            results:
                results === null
                    ? null
                    : schema.array(schema.json()).parse(LogColumn.array(results, dialect)),
            steps:
                steps === null
                    ? null
                    : schema.array(schema.json()).parse(LogColumn.array(steps, dialect)),
            changedAt: changedAt === undefined ? 0 : LogColumn.integer(changedAt),
        };
    },

    /** Read a change entry by its columns' driver types. */
    readChange(row: Readonly<Record<string, unknown>>, dialect: Dialect): LogChange {
        const previous = row["previous"];

        return {
            kind: "change",
            sequence: LogColumn.nullableInteger(row["sequence"]),
            transaction: LogColumn.nullableText(row["transaction"]),
            table: LogColumn.text(row["table"]),
            key: LogColumn.array(row["key"], dialect),
            operation: LogEntry.operation(row["operation"]),
            row: LogColumn.object(row["row"], dialect),
            previous: previous === null ? null : LogColumn.object(previous, dialect),
            scope: LogColumn.text(row["scope"]),
            changedAt: LogColumn.integer(row["changed_at"]),
        };
    },

    /** Read an entry's operation, failing for any other value. */
    operation(value: unknown): LogChange["operation"] {
        if (value !== "insert" && value !== "update" && value !== "delete") {
            throw DatabaseError.of(
                "QUERY_BROKEN",
                `expected an operation from the log, got '${String(value)}'`,
            );
        }

        return value;
    },
};

/** A committed change entry, its sequence and transaction begin entry known. */
export type SequencedEntry = LogChange & {
    readonly sequence: number;
    readonly begin?: LogTransaction;
};
