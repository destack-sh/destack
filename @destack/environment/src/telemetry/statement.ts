import type { Attributes } from "@opentelemetry/api";

/** The span attribute listing the statements a span ran itself by shape: `3 SELECT note`. */
export const STATEMENT_SHAPES_ATTRIBUTE = "destack.db.statement.shapes";

/** The histogram of a statement's engine time, its execution apart from preparing it. */
export const STATEMENT_EXECUTION_METRIC = "destack.db.client.execution.duration";

/** The histogram of a statement's prepare time, recorded once per prepare. */
export const STATEMENT_PREPARE_METRIC = "destack.db.client.prepare.duration";

/** The operation of a statement whose verb `db.operation.name` does not list. */
const QUERY = "QUERY";

/** The statements of one shape, such as `SELECT destack__log`, and the host seconds they took. */
export interface StatementShape {
    /** The shape: its operation, then its table if declared. */
    readonly name: string;
    /** The statements. */
    readonly count: number;
    /** The host seconds from each statement's turn starting to its result. */
    readonly seconds: number;
    /** The host seconds the engine executed them, apart from preparing them. */
    readonly execution: number;
    /** The prepares of their texts. */
    readonly prepares: number;
    /** The host seconds the prepares took. */
    readonly preparation: number;
}

/** The shapes statements run in. */
export const StatementShape = {
    /** Read a statement's shape from its measurement: its operation, then its table if declared. */
    key(attributes: Attributes): string {
        // take its operation, a query without one, then its table
        const named = attributes["db.operation.name"];
        const operation = typeof named === "string" ? named : QUERY;
        const table = attributes["db.collection.name"];

        return typeof table === "string" ? `${operation} ${table}` : operation;
    },
};
