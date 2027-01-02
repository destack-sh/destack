import type { Table } from "@destack/db";
import { integration, authorizationRequest, connection, loan, watch } from "../object/index.ts";

/** The connection kind's tables: its connections, pending authorizations, loans and watches. */
export const connectionTables: readonly Table[] = [
    ...connection.tables,
    ...authorizationRequest.tables,
    ...loan.tables,
    ...watch.tables,
];

/** The integration tables, stored at their primary and replicated by the spaces below. */
export const integrationTables: readonly Table[] = [...integration.tables];
