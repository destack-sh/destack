import type { Table } from "@destack/db";
import {
    integration,
    authorizationRequest,
    connection,
    loan,
    receiver,
    watch,
} from "../object/index.ts";

/** The tables of connections, and of what belongs to them. */
export const connectionTables: readonly Table[] = [
    ...connection.tables,
    ...authorizationRequest.tables,
    ...loan.tables,
    ...receiver.tables,
    ...watch.tables,
];

/** The integration tables, stored at their primary and replicated by the spaces below. */
export const integrationTables: readonly Table[] = [...integration.tables];
