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
import { type Call, ObjectReference } from "@destack/sync";
import type { SourceDescription } from "../declare/index.ts";
import { record, type RecordRow } from "../object/record.ts";
import { BUSY, type Source, source, SYNCED_CONDITION } from "../object/source.ts";
import { SourceDeclaration } from "./declaration.ts";
import { RecordLookup } from "./lookup.ts";
import { EQUAL, RecordReconciliation } from "./record.ts";
import { isManaged, isTrashed, readRow } from "./row.ts";

/** A changed object: the call that marks its record, and its source. */
interface RecordMark {
    /** The call. */
    readonly call: Call;
    /** The time from which it goes to the provider, null for never by itself. */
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

                // read and mark in one transaction, as a run may end meanwhile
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

                    // mark the record, and wake its source unless busy or due by then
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
    // skip ended sources and marked records
    const owner = await view
        .read(source.table)
        .findFirst({ where: { id: source.identifier(row.source.id) } });
    if (owner === undefined || owner.endedAt !== null || row.changedAt !== null) {
        return undefined;
    }

    // skip equal objects and refused changes
    const declaration = await SourceDeclaration.open(store, owner);
    const lookup = new RecordLookup(view, owner, declaration, store.environment.crypto);
    const change = await RecordReconciliation.compare(row, { view, lookup, type });
    const { values, plannedAt } =
        change !== undefined && "values" in change ? change : { values: null, plannedAt: null };
    const isUnconfirmed =
        row.progress !== null ||
        (row.refusedReason === "unconfirmed" && (plannedAt ?? 0) <= (row.refusedAt ?? 0));
    const isRefused =
        row.refusedAt !== null &&
        change !== undefined &&
        (isUnconfirmed || canonicalize(row.refusedValues) === canonicalize(values));
    if (isRefused || (change === undefined && row.refusedAt === null)) {
        return undefined;
    }

    // plan a creation, or send the change at once
    const changedAt = plannedAt ?? at;
    const call = record.call("replace", { ...record.target(row), ...EQUAL, changedAt });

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
        if (mapping === undefined || declaration.methods.create === undefined) {
            continue;
        }

        // skip a draft
        const plannedAt = mapping.plannedAt(object);
        if (mapping.isPlanned && plannedAt === null) {
            continue;
        }

        // skip an object outside the source
        if (!(await isInside(store, view, declaration, row, object))) {
            continue;
        }

        // mark a record under a new key
        const lookup = new RecordLookup(view, row, declaration, store.environment.crypto);
        const key = await lookup.keyFor(objectId);
        const changedAt = mapping.isCreatable ? (plannedAt ?? at) : null;
        const call = record.call("create", {
            ...record.in(row.scope),
            id: await lookup.id({ $type: mapping.record, key }),
            parent: type.reference(row.scope, objectId),
            source: source.reference(row.scope, row.id),
            type: mapping.record,
            key,
            changedAt,
        });

        return { row, call, at: changedAt };
    }

    return undefined;
}

/** Report whether a source has the parent of an object, or gets it as a new one too. */
async function isInside(
    store: ObjectStore,
    view: Snapshot,
    declaration: SourceDeclaration,
    row: Source,
    object: Row,
): Promise<boolean> {
    // find the parent, or its record
    const parent = ObjectReference.parse(object["parent"]);
    if (parent.id === row.parent.id) {
        return true;
    }
    const known = await view
        .read(record.table)
        .findFirst({ where: { source: { id: row.id }, parent: { id: parent.id } } });
    if (known !== undefined) {
        return true;
    }

    // look above a new parent
    const type = store.requireType(parent);
    const above =
        declaration.mappingOf(parent) === undefined
            ? undefined
            : await readRow(view, type, parent.id);

    return (
        above !== undefined &&
        schema.number().parse(above["createdAt"]) >= row.createdAt &&
        !isTrashed(above) &&
        !isManaged(above) &&
        (await isInside(store, view, declaration, row, above))
    );
}
