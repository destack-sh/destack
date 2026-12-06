import { BLOB_TABLES, type Table } from "@destack/db";
import { eventSegment } from "../archive/catalog.ts";
import type { EventKind } from "../kind/kind.ts";
import { personalKey } from "../store/table.ts";

/** The tables of a host's events of some kinds, with the blobs of their segments. */
export function eventTables(kinds: readonly EventKind[]): readonly Table[] {
    return [
        ...kinds.map((kind) => kind.table),
        eventSegment,
        ...BLOB_TABLES,
        ...(kinds.some((kind) => kind.subject !== undefined) ? [personalKey] : []),
    ];
}
