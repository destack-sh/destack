import { defineErrorFamily, type ReasonOf } from "@destack/error";
import { t } from "@destack/locale";
import { schema } from "@destack/schema";

/** The codes PostgreSQL's driver and its socket fail statements with after a close. */
const CLOSED_CODES: ReadonlySet<string> = new Set([
    "CONNECTION_CLOSED",
    "CONNECTION_DESTROYED",
    "CONNECTION_ENDED",
    "ECONNRESET",
    "EPIPE",
]);

/** The refusal of a logged write outside a transaction, as the change triggers word it. */
const OUTSIDE_TRANSACTION =
    /a logged write of .+? runs outside a transaction: run it in a transaction/u;

/** A unique key a write violated: its table and columns as the table declares them. */
export const ViolatedKey = schema.object({
    /** The table's declared name. */
    table: schema.string(),
    /** The key's columns, by their property names. */
    columns: schema.array(schema.string()),
});
/** A unique key a write violated. */
export type ViolatedKey = schema.Infer<typeof ViolatedKey>;

/** The declared names of a database's tables by SQL name: each table's name and its columns'. */
export type NameTable = ReadonlyMap<
    string,
    { readonly name: string; readonly columns: ReadonlyMap<string, string> }
>;

/** The database package's failures, each reason with the call error code it answers. */
export const DatabaseError = defineErrorFamily({
    reasons: {
        // not found
        CHANGES_NOT_FOUND: {
            description: t`Versions from this time are no longer available.`,
        },

        // exists
        ROW_EXISTS: { data: ViolatedKey.nullable() },

        // conflict
        EPOCH_CONFLICT: {},
        TRANSACTION_CONFLICT: {},
        PLAN_CONFLICT: {},
        SCOPE_CONFLICT: {},
        UPDATE_CONFLICT: {},

        // invalid
        QUERY_INVALID: {},
        RECORD_INVALID: {},

        // blocked
        MIGRATION_BLOCKED: {},
        REFERENCE_BLOCKED: {},

        // unsupported
        SNAPSHOT_UNSUPPORTED: {},

        // exhausted
        DISK_EXHAUSTED: {},

        // unavailable
        CONNECTION_UNAVAILABLE: {},
        CONTENT_UNAVAILABLE: {},
        CONTROL_UNAVAILABLE: {},
        OWNER_UNAVAILABLE: {},

        // broken
        CHANNEL_BROKEN: {},
        CONTROL_BROKEN: {},
        DATABASE_BROKEN: {},
        FOLLOW_BROKEN: {},
        MIGRATION_BROKEN: {},
        QUERY_BROKEN: {},
        TRANSACTION_BROKEN: {},
        TREE_BROKEN: {},
    },
});

/** A stable cause of database failures. */
export type DatabaseReason = ReasonOf<typeof DatabaseError>;

/** Read a driver's violated unique key by its declared names, null for an expression key. */
export function violatedKeyOf(error: Error, declared: NameTable): ViolatedKey | null {
    // read SQLite's "UNIQUE constraint failed" message, with namespaced tables
    const failed = /^UNIQUE constraint failed: (.+)$/u.exec(error.message)?.[1];
    if (failed !== undefined) {
        const named = failed.split(", ").map((entry) => entry.split("."));
        const tables = new Set(named.map((path) => path.at(-2)));
        const [table] = tables;

        return tables.size === 1 && table !== undefined
            ? declaredKey(
                  declared,
                  table,
                  named.map((path) => path.at(-1) ?? ""),
              )
            : null;
    }

    // read PostgreSQL's table and key detail, none for an expression key
    const table = "table_name" in error ? error.table_name : undefined;
    const detail = "detail" in error ? error.detail : undefined;
    const keys = typeof detail === "string" ? /^Key \((.*?)\)=\(/u.exec(detail)?.[1] : undefined;

    return typeof table === "string" && keys !== undefined && !keys.includes("(")
        ? declaredKey(declared, table, keys.split(", "))
        : null;
}

/** Reject an unhandled variant. */
export function assertNever(value: never): never {
    throw new TypeError(`unhandled database variant: '${String(value)}'`);
}

/** Classify a failed statement as a conflict, duplicate, broken reference or failed check. */
export function classifyError(error: unknown, declared: NameTable): unknown {
    // return classified and non-driver failures as they are
    if (DatabaseError.is(error) || !(error instanceof Error)) {
        return error;
    }

    // classify by PostgreSQL state or SQLite message
    const code = errorCode(error);
    if (
        code === "40001" ||
        code === "40P01" ||
        error.message.includes("database is locked") ||
        error.message.includes("database table is locked")
    ) {
        return DatabaseError.of(
            "TRANSACTION_CONFLICT",
            "cannot commit the transaction: conflicts with a concurrent transaction",
            {
                cause: error,
            },
        );
    } else if (code === "23505" || error.message.includes("UNIQUE constraint failed")) {
        return DatabaseError.of("ROW_EXISTS", "a record with the same unique key already exists", {
            cause: error,
            data: violatedKeyOf(error, declared),
        });
    } else if (
        code === "23503" ||
        code === "23001" ||
        error.message.includes("FOREIGN KEY constraint failed")
    ) {
        return DatabaseError.of(
            "REFERENCE_BLOCKED",
            "cannot change the record: the change would leave a reference to a missing record",
            {
                cause: error,
            },
        );
    } else if (code === "53100" || error.message.includes("database or disk is full")) {
        return DatabaseError.of("DISK_EXHAUSTED", "transaction exceeds the space on the disk", {
            cause: error,
        });
    } else if (code === "25P01" || OUTSIDE_TRANSACTION.test(error.message)) {
        return DatabaseError.of(
            "TRANSACTION_BROKEN",
            OUTSIDE_TRANSACTION.exec(error.message)?.[0] ?? error.message,
            { cause: error },
        );
    } else if (code === "23514" || error.message.includes("CHECK constraint failed")) {
        return DatabaseError.of(
            "RECORD_INVALID",
            `record is invalid: fails check '${checkOf(error)}'`,
            {
                cause: error,
            },
        );
    }

    return error;
}

/** Read the name of the check a failure violates, from SQLite's message or PostgreSQL's field. */
function checkOf(error: Error): string {
    // read SQLite's message, else PostgreSQL's constraint name
    const failed = /^CHECK constraint failed: (.+)$/u.exec(error.message)?.[1];
    const constraint = "constraint_name" in error ? error.constraint_name : undefined;
    const name = failed ?? constraint;
    if (typeof name !== "string") {
        throw new TypeError(`check failure is invalid: missing the check name: ${error.message}`, {
            cause: error,
        });
    }

    return name;
}

/** Read a driver failure's code, absent for a failure without one. */
export function errorCode(error: unknown): string | undefined {
    return error instanceof Error && "code" in error && typeof error.code === "string"
        ? error.code
        : undefined;
}

/** Report whether a driver failure says that its connection closed. */
export function isDisconnected(failure: unknown): boolean {
    return CLOSED_CODES.has(errorCode(failure) ?? "");
}

/** Report whether a failure, or one it wraps, reports a transaction already aborted. */
export function isAborted(failure: unknown): boolean {
    for (let current = failure; current !== undefined;) {
        if (errorCode(current) === "25P02") {
            return true;
        }
        current = current instanceof Error ? current.cause : undefined;
    }

    return false;
}

/** Report whether an error is or wraps a failure. */
export function wraps(error: unknown, failure: unknown): boolean {
    for (let current = error; current !== undefined;) {
        if (current === failure) {
            return true;
        }
        current = current instanceof Error ? current.cause : undefined;
    }

    return false;
}

/** Name a key of SQL columns as its table declares them, null for an undeclared table. */
function declaredKey(
    declared: NameTable,
    table: string,
    columns: readonly string[],
): ViolatedKey | null {
    // name the table and each column as the table declares them
    const names = declared.get(table);
    const properties = columns.map((column) => names?.columns.get(column));
    if (names === undefined || properties.some((property) => property === undefined)) {
        return null;
    }

    return { table: names.name, columns: properties.flatMap((property) => property ?? []) };
}
