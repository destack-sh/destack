import type { ControllerSet, Snapshot } from "@destack/db/database";
import { ObjectController, type ObjectServer, type ObjectType, Report } from "@destack/object";
import type { ObjectStore } from "@destack/object/server";
import { canonicalize, schema } from "@destack/schema";
import type { Call } from "@destack/sync";
import type { SourceDescription } from "../declare/index.ts";
import { type SourceRecord, sourceRecord } from "../object/source-record.ts";
import { type Source, source, SYNCED_CONDITION } from "../object/source.ts";
import { FollowedSource, isManaged, isTrashed, parentIdOf, readRow } from "./followed.ts";

/** What a changed object is compared in. */
interface NoticeContext {
    /** The time. */
    readonly at: number;
    /** The rows now. */
    readonly view: Snapshot;
    /** The space's store. */
    readonly store: ObjectStore;
}

/** What marks the record of a changed object, and the source that sends the change. */
interface Notice {
    /** The call that marks the record. */
    readonly call: Call;
    /** The source. */
    readonly followed: Source;
}

/** Serve the records of sources. */
export const sourceRecordServer: ObjectServer<typeof sourceRecord> = {
    methods: {
        note: async (call) => {
            // write the given ones alone
            const { values, version, changedAt, refusal, goneAt } = call.input;

            return await call.update({
                ...(values === undefined ? {} : { values }),
                ...(version === undefined ? {} : { version }),
                ...(changedAt === undefined ? {} : { changedAt }),
                ...(refusal === undefined ? {} : { refusal }),
                ...(goneAt === undefined ? {} : { goneAt }),
            });
        },
    },
};

/**
 * Build the jobs that note the changes of the objects that an app's source fills.
 *
 * They watch the objects themselves, as the history of a type leaves some of its fields out.
 */
export function controlSource(
    store: ObjectStore,
    { name, package: owner, inside }: SourceDescription,
): Pick<ControllerSet, "controllers" | "projections"> {
    const projections = inside.map((filled) => {
        // look at each object once it changed
        const type = store.requireType(filled.object);
        const { table } = type;
        const fields = ObjectController.fields(table);

        return ObjectController.project(store, sourceRecord, {
            name: `notice.${owner.id}.${name}.${type.name}`,
            by: ["parent"],
            for: { table, column: "id" },
            reads: [{ table, fields, on: { id: "id" } }],
            keys: "changed",
            reconcile: async ({ key, now: at, database, mutate }) => {
                // skip an object of another type, which a record may be of as well
                if (!type.identifies(key)) {
                    return;
                }

                // compare it with its record, or find the source that a new object belongs to
                const view = database.snapshot();
                const record = await view
                    .read(sourceRecord.table)
                    .findFirst({ where: { parent: { id: key } } });
                const context = { at, view, store };
                const found =
                    record === undefined
                        ? await noticeNew(type, key, context)
                        : await noticeChange(record, context);
                if (found === undefined) {
                    return;
                }

                // mark the record, and wake the source with it
                const { call, followed } = found;
                await mutate([
                    call,
                    Report.call(source, followed, { fields: { dueAt: at } }, SYNCED_CONDITION),
                ]);
            },
        });
    });

    return { controllers: [], projections };
}

/** Compare an object with its record, answering nothing where they are equal or as refused. */
async function noticeChange(
    record: SourceRecord,
    { at, view, store }: NoticeContext,
): Promise<Notice | undefined> {
    // leave the object of an ended source, and one that is marked already
    const followed = await view
        .read(source.table)
        .findFirst({ where: { id: source.identifier(record.source.id) } });
    if (followed === undefined || followed.endedAt !== null || record.changedAt !== null) {
        return undefined;
    }

    // leave one that is equal, unless its refusal is over, and a change refused as it is
    const change = await (await FollowedSource.open(store, followed)).change(view, record);
    const isRefused =
        record.refusal !== null &&
        change !== undefined &&
        canonicalize(record.refusal.values ?? null) === canonicalize(change.values);
    if (isRefused || (change === undefined && record.refusal === null)) {
        return undefined;
    }

    return {
        followed,
        call: sourceRecord.call("note", {
            ...sourceRecord.target(record),
            changedAt: at,
            refusal: null,
        }),
    };
}

/** Find the source that a new object belongs to, answering nothing for any other object. */
async function noticeNew(
    type: ObjectType,
    objectId: string,
    { at, view, store }: NoticeContext,
): Promise<Notice | undefined> {
    // read the object, leaving one that something manages
    const row = await readRow(view, type, objectId);
    if (row === undefined || isTrashed(row) || isManaged(row)) {
        return undefined;
    }
    const parentId = parentIdOf(row);

    // look for it in each source of the app that creates entries, once it followed already
    const sources = await view.read(source.table).findMany({
        where: {
            scope: schema.identifier("space").parse(row["scope"]),
            endedAt: { isNull: true },
        },
        orderBy: { createdAt: "asc", id: "asc" },
    });
    for (const followed of sources) {
        const isApp = followed.definition.packageId === type.package.id;
        const isLater = schema.number().parse(row["createdAt"]) >= followed.createdAt;
        if (!isApp || !isLater) {
            continue;
        }
        const { mapping, methods } = await FollowedSource.open(store, followed);
        const record = mapping.recordOf(type);
        const isInside =
            parentId === followed.parent.id ||
            (await view.read(sourceRecord.table).findFirst({
                where: { source: { id: followed.id }, parent: { id: parentId } },
            })) !== undefined;
        if (record === undefined || methods.create === undefined || !isInside) {
            continue;
        }

        // note it under the key that it gets there
        const key = await mapping.keyFor(objectId);
        const id = await mapping.recordId({ $record: record, key });

        return {
            followed,
            call: sourceRecord.call("create", {
                ...sourceRecord.in(followed.scope),
                id: sourceRecord.identifier(id),
                parent: type.reference(followed.scope, objectId),
                source: source.reference(followed.scope, followed.id),
                record,
                key,
                changedAt: at,
            }),
        };
    }

    return undefined;
}
