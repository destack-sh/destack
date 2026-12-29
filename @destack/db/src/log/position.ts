import { sql, type SQL } from "../sql/index.ts";
import { type JsonValue, schema } from "@destack/schema";
import { ColumnCipher } from "../database/encryption.ts";
import type { Dialect } from "../dialect/dialect.ts";
import { DatabaseError } from "../error/error.ts";
import { LOG, LOG_EPOCH, LOG_START } from "./schema.ts";
import { json } from "../table/column.ts";

/** The names of the head's columns beside rows read by name. */
const HEAD_NAMES: ReadonlySet<string> = new Set([
    "headEpoch",
    "headLogged",
    "headStart",
    "headMatched",
]);

/** The log's columns, read by the driver types they return, since the log writes them all. */
export const LogColumn = {
    /** Read a sequence or time from a number, big integer or numeric text, failing for others. */
    integer(value: unknown): number {
        // read a number, or a big integer PostgreSQL returns as text
        const number =
            typeof value === "number"
                ? value
                : typeof value === "string" || typeof value === "bigint"
                  ? Number(value)
                  : Number.NaN;
        if (!Number.isSafeInteger(number) || number < 0) {
            throw DatabaseError.of(
                "QUERY_BROKEN",
                `expected an integer from the log, got '${String(value)}'`,
            );
        }

        return number;
    },

    /** Read a sequence or time, null for SQL NULL. */
    nullableInteger(value: unknown): number | null {
        return value === null ? null : LogColumn.integer(value);
    },

    /** Read text, failing for any other value. */
    text(value: unknown): string {
        if (typeof value !== "string") {
            throw DatabaseError.of(
                "QUERY_BROKEN",
                `expected text from the log, got '${String(value)}'`,
            );
        }

        return value;
    },

    /** Read text, null for SQL NULL. */
    nullableText(value: unknown): string | null {
        return value === null ? null : LogColumn.text(value);
    },

    /** Read a JSON array: SQLite's text, which it parses, or PostgreSQL's parsed value. */
    array(value: unknown, dialect: Dialect): readonly unknown[] {
        const parsed = parseJson(value, dialect);
        if (!Array.isArray(parsed)) {
            throw DatabaseError.of(
                "QUERY_BROKEN",
                `expected an array from the log, got '${String(value)}'`,
            );
        }

        return parsed;
    },

    /** Read a JSON object: SQLite's text, which it parses, or PostgreSQL's parsed value. */
    object(value: unknown, dialect: Dialect): Readonly<Record<string, unknown>> {
        const parsed = parseJson(value, dialect);
        if (!isObject(parsed)) {
            throw DatabaseError.of(
                "QUERY_BROKEN",
                `expected an object from the log, got '${String(value)}'`,
            );
        }

        return parsed;
    },

    /** Encrypt an array as a column's JSON text under the database's key. */
    encrypt(value: readonly JsonValue[], name: string, cipher: ColumnCipher | undefined): string {
        const key = ColumnCipher.require(cipher, { definition: { name } });

        return JSON.stringify(key.encrypt(JSON.stringify(value), name, "randomized"));
    },

    /** Read a column's array, decrypting a text with the database's key. */
    decrypt(
        value: unknown,
        name: string,
        cipher: ColumnCipher | undefined,
        dialect: Dialect,
    ): readonly JsonValue[] {
        // read a plain array
        const parsed = parseJson(value, dialect);
        if (Array.isArray(parsed)) {
            return schema.array(schema.json()).parse(parsed);
        }

        // decrypt a secret one
        const key = ColumnCipher.require(cipher, { definition: { name } });
        const decrypted = LogColumn.text(key.decrypt(parsed, name));

        return schema.array(schema.json()).parse(JSON.parse(decrypted));
    },
};

/** The schema of a position in the log. */
const logPositionSchema = schema.object({
    /** The log's identifier, which a restore preserves. */
    log: schema.string().min(1),
    /** The log's epoch, renewed when the database is restored. */
    epoch: schema.string().min(1),
    /** The log sequence within the epoch. */
    sequence: schema.number().int().nonnegative(),
});
/** A position in a log: the log, an epoch and a sequence within it. */
export type LogPosition = schema.Infer<typeof logPositionSchema>;

/** A position in a log: the log, an epoch and a sequence within it. */
export const LogPosition = Object.assign(logPositionSchema, {
    /** Define a column of positions, whose rows the history tables keep while a row has one. */
    column(name: string): ReturnType<typeof json<LogPosition>> {
        return json(name, LogPosition, { isPosition: true });
    },

    /** Report whether a position is later than another of the same log, refusing another log's. */
    isAfter(position: LogPosition, other: LogPosition): boolean {
        if (position.log !== other.log) {
            throw new TypeError(
                `cannot compare positions of logs '${position.log}' and '${other.log}'`,
            );
        }

        return position.epoch === other.epoch
            ? position.sequence > other.sequence
            : position.epoch > other.epoch;
    },

    /** Take the earliest of some positions of the same log. */
    earliest(position: LogPosition, ...others: readonly LogPosition[]): LogPosition {
        return others.reduce(
            (earliest, other) => (LogPosition.isAfter(earliest, other) ? other : earliest),
            position,
        );
    },

    /** Report whether two positions name the same place in the same log. */
    same(position: LogPosition, other: LogPosition): boolean {
        return (
            position.log === other.log &&
            position.epoch === other.epoch &&
            position.sequence === other.sequence
        );
    },
});

/** A position in one scope's log, which a read waits for to be at least as fresh. */
export const Watermark = schema.object({
    /** The scope whose database has the log. */
    scope: schema.string().min(1),
    /** The log's identifier, which a restore preserves. */
    log: schema.string().min(1),
    /** The log's epoch, renewed when the database is restored. */
    epoch: schema.string().min(1),
    /** The log sequence within the epoch. */
    sequence: schema.number().int().nonnegative(),
});
/** A position in one scope's log. */
export type Watermark = schema.Infer<typeof Watermark>;

/** A request's results a retry replays. */
export interface LogReplay {
    /** The authenticated caller. */
    readonly caller: string;
    /** The request's key among the caller's requests. */
    readonly request: string;
    /** The results in call order. */
    readonly results: readonly JsonValue[];
    /** The steps of each of the request's calls in the order they ran. */
    readonly steps: readonly JsonValue[];
    /** Whether they have a secret, which the log encrypts them for. */
    readonly isSecret?: boolean;
}

/** A committed request as the log has it: its results, its steps and where it stands. */
export interface LogRequest extends Pick<LogReplay, "results" | "steps"> {
    /** The position before the request's first change. */
    readonly before: LogPosition;
    /** The position of the request's commit. */
    readonly position: LogPosition;
}

/** The log's head as selection fields: log, epoch, latest sequence and log start. */
export function headFields(dialect: Dialect): {
    readonly log: SQL<string>;
    readonly epoch: SQL<string>;
    readonly logged: SQL<number | null>;
    readonly logStart: SQL<number>;
} {
    // read SQLite's latest commit entry
    const log = sql.relation(LOG);
    const logged =
        dialect === "sqlite"
            ? sql`(SELECT sequence FROM ${log} WHERE kind = 'commit' ORDER BY sequence DESC LIMIT 1)`
            : sql`(SELECT max(sequence) FROM ${log})`;

    return {
        log: sql`(SELECT log FROM ${sql.relation(LOG_EPOCH)} WHERE slot = 1)`.mapWith((value) =>
            LogColumn.text(value),
        ),
        epoch: sql`(SELECT epoch FROM ${sql.relation(LOG_EPOCH)} WHERE slot = 1)`.mapWith((value) =>
            LogColumn.text(value),
        ),
        logged: logged.mapWith((value) => LogColumn.nullableInteger(value)),
        // read the furthest compaction of any table, which wakes every table behind it
        logStart: sql`COALESCE((SELECT max(sequence) FROM ${sql.relation(LOG_START)}), 0)`.mapWith(
            (value) => LogColumn.integer(value),
        ),
    };
}

/** Require a log entry to be committed. */
export function committedEntry(dialect: Dialect, entry: SQL): SQL {
    return dialect === "sqlite"
        ? sql`${entry}.sequence <= (SELECT sequence FROM ${sql.relation(LOG)} WHERE kind = 'commit' ORDER BY sequence DESC LIMIT 1)`
        : sql`TRUE`;
}

/** Select the log's head in one row: its log, epoch, latest sequence and log start. */
export function selectHead(dialect: Dialect): SQL {
    const head = headFields(dialect);

    return sql`SELECT ${head.log} AS log, ${head.epoch} AS epoch, ${head.logged} AS logged, ${head.logStart} AS "logStart"`;
}

/** Select a numbered statement's rows by ordinal beside the log's head, alone without rows. */
export function selectBesideHead(rows: SQL, dialect: Dialect): SQL {
    return sql`SELECT head.epoch, head.logged, head."logStart", matched.*
        FROM (${selectHead(dialect)}) AS head
        LEFT JOIN (${rows}) AS matched ON TRUE
        ORDER BY matched.ordinal`;
}

/** Split a read beside the head into the head's epoch and sequence and the rows' values. */
export function splitHead(read: readonly (readonly unknown[])[]): {
    readonly epoch: string;
    readonly sequence: number;
    readonly rows: unknown[][];
} {
    // take the head from the first row, which a read beside the head always has
    const [first] = read;
    if (first === undefined) {
        throw new TypeError("a read beside the head returned no head");
    }
    const [epoch, logged, logStart] = first;
    const sequence = latestOf(LogColumn.nullableInteger(logged), LogColumn.integer(logStart));

    // take the rows after the head, none when the lone row has no ordinal
    const isEmpty = first.at(-1) === null;
    const rows = isEmpty ? [] : read.map((row) => row.slice(3));

    return { epoch: LogColumn.text(epoch), sequence, rows };
}

/** Select a statement's rows by column name with the log's head, alone without rows. */
export function selectWithHead(rows: SQL, dialect: Dialect): SQL {
    return sql`SELECT head.epoch AS "headEpoch", head.logged AS "headLogged", head."logStart" AS "headStart", matched.*
        FROM (${selectHead(dialect)}) AS head
        LEFT JOIN (SELECT 1 AS "headMatched", result.* FROM (${rows}) AS result) AS matched ON TRUE`;
}

/** Split rows read by name with the head into the head's epoch and sequence and the rows. */
export function splitWithHead(read: readonly Readonly<Record<string, unknown>>[]): {
    readonly epoch: string;
    readonly sequence: number;
    readonly rows: readonly Readonly<Record<string, unknown>>[];
} {
    // take the head from the first row, which a read with the head always has
    const [first] = read;
    if (first === undefined) {
        throw new TypeError("a read with the head returned no head");
    }
    const { headEpoch, headLogged, headStart, headMatched } = first;
    const sequence = latestOf(LogColumn.nullableInteger(headLogged), LogColumn.integer(headStart));

    // take the rows without the head, none when the lone row matched nothing
    const rows = (headMatched === null ? [] : read).map((row) =>
        Object.fromEntries(Object.entries(row).filter(([name]) => !HEAD_NAMES.has(name))),
    );

    return { epoch: LogColumn.text(headEpoch), sequence, rows };
}

/** Read a head's latest sequence: the latest logged one, or the log start. */
export function latestOf(logged: number | null, logStart: number): number {
    return logged === null ? logStart : Math.max(logged, logStart);
}

/** Parse a JSON column: SQLite's text, or PostgreSQL's value its driver parsed. */
function parseJson(value: unknown, dialect: Dialect): unknown {
    // parse SQLite JSON text, skipping JSON.parse for empty arrays and objects
    if (dialect === "sqlite") {
        const raw = LogColumn.text(value);
        if (raw === "[]") {
            return [];
        }
        if (raw === "{}") {
            return {};
        }

        return JSON.parse(raw);
    }

    return value;
}

/** Report whether a parsed JSON value is an object. */
function isObject(value: unknown): value is Readonly<Record<string, unknown>> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
