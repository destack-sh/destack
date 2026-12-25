import type { Table } from "@destack/db";
import { source, record } from "../object/index.ts";

/** The tables of the bridge package. */
export const bridgeTables: readonly Table[] = [...source.tables, ...record.tables];
