import type { Row } from "@destack/db";
import type { Snapshot } from "@destack/db/database";
import {
    ObjectController,
    type ObjectControllerSet,
    type ObjectType,
    Report,
} from "@destack/object";
import type { ObjectStore } from "@destack/object/server";
import { canonicalize, schema } from "@destack/schema";
import type { Call } from "@destack/sync";
import type { SourceDescription } from "../declare/index.ts";
import { Creation, record, type RecordRow } from "../object/record.ts";
import { BUSY, type Source, source, SYNCED_CONDITION } from "../object/source.ts";
import { SourceDeclaration } from "./declaration.ts";
import { RecordLookup } from "./lookup.ts";
import type { RecordMapping } from "./mapping.ts";
import { EQUAL, RecordReconciliation } from "./record.ts";
import { isManaged, isTrashed, parentOf, readRow } from "./row.ts";

/** A changed object: the call that marks its record, and its source. */
interface RecordMark {
    /** The call. */
    readonly call: Call;
    /** The time to send it, null where its parent or child sends it. */
    readonly at: number | null;
    /** The source. */
    readonly row: Source;
}

/**
 * Build the jobs that mark the records of changed objects.
 *
 * They watch objects directly, because the history leaves out some fields.
 */
export function controlSource(
    store: ObjectStore,
    { name, package: owner, inside }: SourceDescription,
): Pick<ObjectControllerSet, "controllers" | "projections"> {
    const projections = inside.map(({ object }) => {
        // watch each object of the type
        const type = store.requireType(object);
        const { table } = type;
        const fields = ObjectController.fields(table);

        return ObjectController.project(store, record, {
            name: `mark.${owner.id}.${name}.${type.name}`,
            by: ["parent"],
            for: { table, column: "id" },
            reads: [{ table, fields, on: { id: "id" } }],
            keys: "changed",
            reconcile: async ({ key, now: at, database, mutate }) => {
                // skip other types
                if (!type.identifies(key)) {
                    return;
                }

                // compare and mark in one transaction
                await database.commit(async (transaction) => {
                    // compare the object with its record
                    const view = transaction.view();
                    const row = await view
                        .read(record.table)
                        .findFirst({ where: { parent: { id: key } } });
                    const mark =
                        row === undefined
                            ? await markCreation(store, view, type, key, at)
                            : await markChange(store, view, type, row, at);
                    if (mark === undefined) {
                        return;
                    }

                    // mark the record, and wake its source
                    const { conditions, dueAt } = mark.row;
                    const isBusy = conditions[SYNCED_CONDITION]?.reason === BUSY;
                    const next = mark.at === null ? Infinity : Math.max(mark.at, at);
                    const report = { fields: { dueAt: next } };
                    const wake = Report.call(source, mark.row, report, SYNCED_CONDITION);
                    const isDue = isBusy || next === Infinity || (dueAt ?? Infinity) <= next;
                    await mutate(isDue ? [mark.call] : [mark.call, wake], { transaction });
                });
            },
        });
    });

    return { controllers: [], projections };
}

/** Mark the record of a changed object, absent where nothing needs sending. */
async function markChange(
    store: ObjectStore,
    view: Snapshot,
    type: ObjectType,
    row: RecordRow,
    at: number,
): Promise<RecordMark | undefined> {
    // require the source
    const owner = await view
        .read(source.table)
        .findFirst({ where: { id: source.identifier(row.source.id) } });
    if (owner === undefined) {
        return undefined;
    }

    // delete the record of a purged object once its deletion is sent
    const isEnded = owner.endedAt !== null;
    const isMarked = !isEnded && row.changedAt !== null;
    const object = await readRow(view, type, row.parent.id);
    if (object === undefined && !isMarked) {
        return { row: owner, call: record.call("delete", record.target(row)), at: null };
    }

    // skip ended sources and marked records, except a creation before the planned time
    const creation = new Creation(row);
    const isWaiting = creation.isWaiting(at);
    if (isEnded || (isMarked && !isWaiting)) {
        return undefined;
    }

    // leave a disconnected change until a person changes the object
    const isDisconnected = row.refusedReason === "disconnected";
    const updatedAt = object === undefined ? 0 : schema.number().parse(object["updatedAt"]);
    if (isDisconnected && updatedAt <= (row.refusedAt ?? 0)) {
        return undefined;
    }

    // compare the object with the record
    const declaration = await SourceDeclaration.open(store, owner);
    const lookup = new RecordLookup(view, owner, declaration, store.environment.crypto);
    const change = await RecordReconciliation.compare(row, { view, lookup, type });
    const { values, plannedAt } =
        change !== undefined && "values" in change ? change : { values: null, plannedAt: null };

    // stop the creation of a deleted object
    if (change?.method === "stop") {
        const refusal = { ...EQUAL, refusedAt: at, refusedReason: "stopped" as const };
        const call = record.call("replace", { ...record.target(row), ...refusal });

        return { row: owner, call, at: null };
    }

    // set the time to send, none for a draft
    let changedAt: number | null = plannedAt ?? at;
    if (change === undefined && isWaiting) {
        changedAt = null;
    }
    // skip an equal object, except to clear a refusal
    else if (change === undefined) {
        const isPlanned = declaration.mapping(row.type)?.isPlanned === true;
        const isStopped = creation.isOpen && object !== undefined && isTrashed(object) && isPlanned;
        if (row.refusedAt === null || isStopped) {
            return undefined;
        }
    }
    // skip a creation with the same planned time
    else if (isWaiting && plannedAt === creation.plannedAt) {
        return undefined;
    }
    // skip a change that stays refused
    else if (row.refusedAt !== null) {
        const isSame = canonicalize(row.refusedValues) === canonicalize(values);
        if (isSame || creation.isRefusedAt(plannedAt, at)) {
            return undefined;
        }
    }

    // mark the record
    const state = { ...EQUAL, plannedAt: creation.isOpen ? changedAt : null, changedAt };
    const call = record.call("replace", { ...record.target(row), ...state });

    return { row: owner, call, at: changedAt };
}

/** Mark the record of a new object, absent without a source for it. */
async function markCreation(
    store: ObjectStore,
    view: Snapshot,
    type: ObjectType,
    objectId: string,
    at: number,
): Promise<RecordMark | undefined> {
    // skip managed objects
    const object = await readRow(view, type, objectId);
    if (object === undefined || isTrashed(object) || isManaged(object)) {
        return undefined;
    }

    // find the source among those that create records
    const sources = await view.read(source.table).findMany({
        where: {
            scope: schema.identifier("space").parse(object["scope"]),
            endedAt: { isNull: true },
        },
        orderBy: { createdAt: "asc", id: "asc" },
    });
    for (const row of sources) {
        const isSamePackage = row.definition.packageId === type.package.id;
        const isLater = schema.number().parse(object["createdAt"]) >= row.createdAt;
        if (!isSamePackage || !isLater) {
            continue;
        }
        const declaration = await SourceDeclaration.open(store, row);
        const mapping = declaration.mappingOf(type.typeReference);
        if (mapping === undefined || !mapping.isCreatable) {
            continue;
        }

        // skip a draft
        const plannedAt = mapping.plannedAt(object);
        if (mapping.isPlanned && plannedAt === null) {
            continue;
        }

        // skip an object of another parent
        if (!(await isInside(store, view, { declaration, mapping, row, object }))) {
            continue;
        }

        // mark a record under a new key
        const lookup = new RecordLookup(view, row, declaration, store.environment.crypto);
        const key = await lookup.keyFor(objectId);
        const changedAt = plannedAt ?? at;
        const call = record.call("create", {
            ...record.in(row.scope),
            id: await lookup.id({ $type: mapping.record, key }),
            parent: type.reference(row.scope, objectId),
            source: source.reference(row.scope, row.id),
            type: mapping.record,
            key,
            plannedAt: changedAt,
            changedAt,
        });

        return { row, call, at: changedAt };
    }

    return undefined;
}

/** Report whether an object is inside the object of a source. */
async function isInside(
    store: ObjectStore,
    view: Snapshot,
    {
        declaration,
        mapping,
        row,
        object,
    }: {
        readonly declaration: SourceDeclaration;
        readonly mapping: RecordMapping;
        readonly row: Source;
        readonly object: Row;
    },
): Promise<boolean> {
    // accept an object at the top
    const parent = parentOf(object);
    if (parent === undefined) {
        return mapping.rootIdOf(object) === row.parent.id;
    } else if (parent.id === row.parent.id) {
        return true;
    }

    // accept a parent with a record
    const known = await view
        .read(record.table)
        .findFirst({ where: { source: { id: row.id }, parent: { id: parent.id } } });
    if (known !== undefined) {
        return true;
    }

    // check a new parent
    const type = store.requireType(parent);
    const next = declaration.mappingOf(parent);
    const above = next?.isCreatable === true ? await readRow(view, type, parent.id) : undefined;

    return (
        next !== undefined &&
        above !== undefined &&
        schema.number().parse(above["createdAt"]) >= row.createdAt &&
        !isTrashed(above) &&
        !isManaged(above) &&
        (await isInside(store, view, { declaration, mapping: next, row, object: above }))
    );
}
