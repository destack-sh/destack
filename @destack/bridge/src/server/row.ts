import type { ManagerColumns } from "@destack/access";
import { Row, Table } from "@destack/db";
import type { Snapshot } from "@destack/db/database";
import type { ObjectType } from "@destack/object";
import { ObjectReference } from "@destack/sync";
import { BridgeError } from "../error/error.ts";

/** Read the row of an object, in the trash too. */
export async function readRow(
    view: Snapshot,
    type: ObjectType,
    id: string,
): Promise<Row | undefined> {
    const row = await view.read(type.table).findFirst({ where: { id } });

    return row === undefined ? undefined : Row.parse(row);
}

/** Report whether an object has a manager. */
export function isManaged(row: Row): boolean {
    return (row["managerInstallationId"] ?? null) !== null;
}

/** Report whether an object is in the trash with its parent. */
export function isTrashedWithParent(row: Row): boolean {
    return row["isTrashedWithParent"] === true;
}

/** Report whether an object is in the trash. */
export function isTrashed(row: Row): boolean {
    return row["deletedAt"] !== null && row["deletedAt"] !== undefined;
}

/** Read the parent, absent at the top. */
export function parentOf(row: Row): ObjectReference | undefined {
    const parent = row["parent"] ?? null;

    return parent === null ? undefined : ObjectReference.parse(parent);
}

/** Read the manager columns of a row. */
export function managedBy(type: ObjectType, object: Row): ManagerColumns {
    if (!type.isDeclarable()) {
        throw BridgeError.of("RECORD_INVALID", `source is invalid: nothing manages '${type.name}'`);
    }

    return Table.record(type.table, object);
}
