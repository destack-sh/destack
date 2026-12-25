import type { Table } from "@destack/db";
import { integration, authorizationRequest, connection, loan } from "../object/index.ts";

/** The connection kind's tables: its connections, pending authorizations and loans. */
export const connectionTables: readonly Table[] = [
    ...connection.tables,
    ...authorizationRequest.tables,
    ...loan.tables,
];

/** The integration tables, stored at their primary and replicated by the spaces below. */
export const integrationTables: readonly Table[] = [...integration.tables];
