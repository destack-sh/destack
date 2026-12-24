import type { Table } from "@destack/db";
import { source, sourceRecord } from "../object/index.ts";

/** The tables of sources and of the records their objects are kept equal to. */
export const bridgeTables: readonly Table[] = [...source.tables, ...sourceRecord.tables];
