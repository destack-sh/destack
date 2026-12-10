import type { Attributes } from "@opentelemetry/api";

/** The span attribute listing the statements a span ran itself by shape: `3 SELECT note`. */
export const STATEMENT_TABLES_ATTRIBUTE = "db.client.operation.tables";

/** The operation of a statement whose verb `db.operation.name` does not list. */
const QUERY = "QUERY";

/** The shapes statements run in, such as `SELECT destack__log`. */
export const StatementShape = {
    /** Read a statement's shape from its measurement: its operation, then its table if declared. */
    of(attributes: Attributes): string {
        // name it by its operation, a query without one, then its table
        const named = attributes["db.operation.name"];
        const operation = typeof named === "string" ? named : QUERY;
        const table = attributes["db.collection.name"];

        return typeof table === "string" ? `${operation} ${table}` : operation;
    },
};
