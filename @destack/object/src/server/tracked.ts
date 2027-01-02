import type { Caller, Relationship } from "@destack/access";
import type { Authorizer } from "@destack/access/authorizer";
import type { Authorization } from "./authorization.ts";
import { ObjectError } from "../error/error.ts";
import {
    canonicalize,
    type DigestCrypto,
    Duration,
    Identifier,
    present,
    schema,
    type Uuid,
} from "@destack/schema";
import { type ObjectReference, Subject } from "@destack/sync";
import { Condition, inArray, LogPosition, type Row, type Select, TABLE, Table } from "@destack/db";
import {
    batchesOf,
    type DatabaseDifference,
    type RowDifference,
    type Transaction,
} from "@destack/db/database";
import type { Environment } from "@destack/environment";
import type { MethodCall } from "../method/call.ts";
import type { ObjectType } from "../object/object.ts";
import type { VersionId } from "../replica/replica.ts";
import { textChunkTable } from "../text/table.ts";
import type { ObjectStore } from "./store.ts";
import type { TrackedDefinition } from "../trait/tracked.ts";
import { checkpoint } from "../history/checkpoint.ts";
import { Revision, revision } from "../history/revision.ts";
import type { FieldRevision, RevisionKind, RevisionShare } from "../history/line.ts";

/** The namespace of the identifiers of revisions that a request derives. */
const REVISION_NAMESPACE: Uuid = "019b6a52-6f0e-7c51-9a37-3d1f0c8e5b24";

/** The most revisions one transaction writes: 1024 of about 500 B are 500 kB. */
const BATCH_REVISIONS = 1024;

/** The request that wrote a difference. */
interface DifferenceRequest {
    /** Its identifier. */
    readonly requestId: string;
    /** The person. */
    readonly caller: Subject;
    /** The time, in UTC epoch milliseconds. */
    readonly time: number;
    /** The log position before the difference. */
    readonly from: LogPosition;
    /** The kind of its revisions. */
    readonly kind: "create" | "revert" | "restore";
}

/** The fields that a difference changed outside the row of an object. */
interface ObjectEdit {
    /** The text fields. */
    readonly texts: Set<string>;
    /** The changed relations. */
    readonly relations: Set<string>;
}

/** The history of tracked objects: its required reads and the revisions changes record. */
export const TrackedHistory = {
    /** Report whether a type's changes are recorded: it is tracked, or it has content. */
    isRecorder(type: ObjectType): boolean {
        const isContent = Object.values(type.leaves).some((field) => field.isContent);

        return type.declared.tracked !== undefined || isContent;
    },

    /** List the types a store serves for some types: those, and the revisions they record. */
    types(types: readonly ObjectType[]): readonly ObjectType[] {
        const isRecording = types.some((type) => TrackedHistory.isRecorder(type));
        const isServed = types.some((type) => type.same(revision));

        return isRecording && !isServed ? [...types, revision] : types;
    },

    /** List each tracked object whose activities nothing serves or whose reads lack history. */
    refusals(
        objects: readonly ObjectType[],
        authorizer: Authorizer,
    ): { readonly object: ObjectType; readonly error: TypeError }[] {
        return objects.flatMap((recorder) => {
            // skip an object whose log does not keep its history
            if (!TrackedHistory.isRecorder(recorder)) {
                return [];
            }

            // refuse an object whose revision type nothing here serves
            if (!objects.some((served) => served.same(revision))) {
                const error = new TypeError(
                    `object '${recorder.name}' records history in '${revision.name}', which nothing here serves`,
                );

                return [{ object: recorder, error }];
            }

            // follow the object's read permission on its own walk
            const reading = present(recorder.reading, `the read permission of ${recorder.name}`);
            const error = TrackedHistory.refusal(recorder, recorder, reading.name, {
                objects,
                authorizer,
                followed: new Set(),
            });

            return error === undefined ? [] : [{ object: recorder, error }];
        });
    },

    /** Read what a change does to its object: creates it, restores a version, or updates it. */
    kind(context: MethodCall, before: Row | undefined): RevisionKind {
        // create an object without a row before
        if (before === undefined) {
            return "create";
        }
        // restore a version through the history's revert, one change taken back being an update
        else if (
            context.method.kind === "revert" &&
            context.input["of"] === undefined &&
            context.input["request"] === undefined
        ) {
            return "revert";
        }
        // update it otherwise
        else {
            return "update";
        }
    },

    /** Read the values of changed fields as JSON, and the changed text fields without them. */
    values(
        { except }: Pick<TrackedDefinition, "except">,
        {
            object,
            before: earlier,
            after: later,
            changed,
        }: {
            readonly object: ObjectType;
            readonly before: Row | undefined;
            readonly after: Row | undefined;
            readonly changed: readonly string[];
        },
    ): { readonly values: (readonly [string, FieldRevision])[]; readonly texts: string[] } {
        // leave out the fields without a history, and those that not every reader sees
        const excepted = new Set(except);
        const guarded = new Set(object.concealable(object.reading?.name));
        const { [TABLE]: table } = object.table;
        const recorded = changed.filter((name) => !excepted.has(name));
        const texts = recorded.filter((name) => object.text.includes(name));
        const before = earlier === undefined ? {} : table.encodeRecord(earlier);
        const after = later === undefined ? {} : table.encodeRecord(later);

        // skip a field left as it was
        const values = recorded
            .filter(
                (name) =>
                    !texts.includes(name) &&
                    !guarded.has(name) &&
                    table.columns[name]?.definition.encryption === undefined,
            )
            .map(
                (name) =>
                    [name, { before: before[name] ?? null, after: after[name] ?? null }] as const,
            )
            .filter(([, value]) =>
                earlier === undefined || later === undefined
                    ? value.before !== null || value.after !== null
                    : canonicalize(value.before) !== canonicalize(value.after),
            );

        return { values, texts };
    },

    /** Read the object and the field whose text a row is a piece of, absent for any other row. */
    textOf(table: Table, row: Row): { readonly id: string; readonly field: string } | undefined {
        // skip the rows of other tables
        if (table[TABLE].sqlName !== textChunkTable[TABLE].sqlName) {
            return undefined;
        }

        return {
            id: schema.string().parse(row["parentId"]),
            field: schema.string().parse(row["field"]),
        };
    },

    /** Record a served change of some fields in the caller's current or a new revision. */
    async record(
        options: TrackedDefinition,
        context: MethodCall,
        change: {
            readonly object: ObjectType;
            readonly parent: ObjectReference;
            readonly before: Row | undefined;
            readonly after: Row;
            readonly changed: readonly string[];
            readonly relations: readonly string[];
            readonly from: LogPosition;
        },
    ): Promise<void> {
        // skip an object without a history
        const { object, parent } = change;
        if (!TrackedHistory.matches(options, object, change.after)) {
            return;
        }

        // read each changed field's values, the text fields apart
        const { values, texts } = TrackedHistory.values(options, change);

        // skip a call that changed only shares
        const kind = TrackedHistory.kind(context, change.before);
        const isUnchanged =
            values.length === 0 && texts.length === 0 && change.relations.length === 0;
        if (kind === "update" && isUnchanged) {
            return;
        }

        // find the caller's latest revision (a brand-new object created here has no prior revision)
        const table = revision.table;
        const caller = Subject.object(
            present(context.caller.subject, "the author of a tracked change"),
        );
        const actors = [...context.caller.actors];
        const isRevised =
            change.before !== undefined ||
            (context.method.kind !== "create" && context.transaction.changes.writes([table]) > 0);
        const latest = isRevised
            ? await TrackedHistory.latestRevision(context, { parent, caller }, change.from.log)
            : undefined;

        // continue a revision this transaction wrote
        const isSameTransaction =
            latest !== undefined &&
            context.transaction.changes.change(table, { id: latest.id }) !== undefined;

        // tell a change of phase, such as a move to the trash, from an edit
        const marksOf = (names: readonly string[]) =>
            object.recordedMarks.filter((mark) => names.includes(mark));
        const marks = marksOf(values.map(([name]) => name));
        const latestMarks = marksOf(Object.keys(latest?.fields ?? {}));

        // find whether the object still has the values that the revision wrote
        // TODO #Incomplete: compare text fields and relations, whose values a revision lacks
        const upgraded = latest === undefined ? undefined : object.upgradeRevision(latest);
        const { [TABLE]: definition } = object.table;
        const row = change.before === undefined ? {} : definition.encodeRecord(change.before);
        const isCurrent = Object.entries(upgraded?.fields ?? {}).every(
            ([name, { after }]) => canonicalize(after) === canonicalize(row[name] ?? null),
        );

        // continue a recent update by the same actors with another of one phase or none
        const session = Duration.milliseconds(options.session ?? SESSION);
        const isSession =
            latest !== undefined &&
            isCurrent &&
            kind === "update" &&
            context.method.kind !== "revert" &&
            canonicalize(marks) === canonicalize(latestMarks) &&
            latest.kind === "update" &&
            latest.endedAt > context.now - session &&
            canonicalize(latest.actors) === canonicalize(actors);

        // continue the revision
        if (latest !== undefined && upgraded !== undefined && (isSameTransaction || isSession)) {
            const continued = values.map(([name, value]) => {
                const first = upgraded.fields[name] ?? value;

                return [name, { before: first.before, after: value.after }] as const;
            });
            const merged = { ...upgraded.fields, ...Object.fromEntries(continued) };
            const fields = Object.fromEntries(
                Object.entries(merged).filter(
                    ([, value]) => canonicalize(value.before) !== canonicalize(value.after),
                ),
            );
            const continuedTexts = [...new Set([...upgraded.texts, ...texts])];
            const relations = [...new Set([...latest.relations, ...change.relations])];

            // remove an update session whose changes undo each other
            const isUndone =
                latest.kind === "update" &&
                Object.keys(fields).length === 0 &&
                continuedTexts.length === 0 &&
                relations.length === 0;
            await context.write({
                table,
                before: latest,
                after: isUndone
                    ? null
                    : {
                          ...latest,
                          endedAt: context.now,
                          edition: object.edition,
                          fields,
                          texts: continuedTexts,
                          relations,
                          changes: latest.changes + 1,
                          revision: latest.revision + 1,
                          updatedAt: context.now,
                      },
            });
        }
        // start a revision from the position before the change
        else {
            await context.write({
                table,
                before: null,
                after: Table.complete(table, {
                    id: Identifier.create("revision", context.execution.store.environment),
                    scope: context.scope,
                    parent,
                    caller,
                    actors,
                    kind,
                    requestId: context.requireRequestId(),
                    startedAt: context.now,
                    endedAt: context.now,
                    from: change.from,
                    edition: object.edition,
                    fields: Object.fromEntries(values),
                    texts,
                    relations: change.relations,
                    share: null,
                    changes: 1,
                    createdAt: context.now,
                    updatedAt: context.now,
                }),
            });
        }
    },

    /** Report whether a tracked type records the history of a row. */
    matches({ where }: TrackedDefinition, { table, name }: ObjectType, row: Row): boolean {
        return (
            where === undefined ||
            Condition.matches(where, table, table[TABLE].encodeRecord(row), (placeholder) => {
                throw new TypeError(
                    `history of '${name}' is invalid: has placeholder '${placeholder}'`,
                );
            })
        );
    },

    /** Record the removal of an object whose history outlives it. */
    async remove(
        options: TrackedDefinition,
        context: MethodCall,
        change: {
            readonly object: ObjectType;
            readonly parent: ObjectReference;
            readonly before: Row;
            readonly from: LogPosition;
        },
    ): Promise<void> {
        // skip an object without a history, and one that an earlier call of the transaction removed
        const table = revision.table;
        const { object, parent, before, from } = change;
        const isRemoved = context.transaction.changes.changes.some(
            ({ table: written, after }) =>
                written === table &&
                after?.["parentId"] === parent.id &&
                (after["removedAt"] ?? null) !== null,
        );
        if (isRemoved || !TrackedHistory.matches(options, object, before)) {
            return;
        }

        // read the last values and the revisions
        const removedAt = context.now;
        const changed = object.changed(before, {});
        const { values } = TrackedHistory.values(options, {
            object,
            before,
            after: undefined,
            changed,
        });
        const last = Object.fromEntries(values);
        const revisions = await context.transaction.read(table).findMany({
            where: { parent, removedAt: { isNull: true } },
            orderBy: { endedAt: "desc" },
        });
        const deletion = revisions.find(
            ({ fields }) => (fields["deletedAt"]?.after ?? null) !== null,
        );

        // mark each revision, and write the last values into the deletion's
        for (const each of revisions) {
            const fields = { ...last, ...object.upgradeRevision(each).fields };
            const removal = each === deletion ? { fields, edition: object.edition } : {};
            await context.write({
                table,
                before: each,
                after: {
                    ...each,
                    ...removal,
                    removedAt,
                    revision: each.revision + 1,
                    updatedAt: context.now,
                },
            });
        }

        // write the deletion of an object that no call marked before, beside the missing parent
        if (deletion === undefined) {
            const caller = present(context.caller.subject, "the author of a tracked change");
            await context.transaction.write({
                table,
                before: null,
                after: Table.complete(table, {
                    id: Identifier.create("revision", context.execution.store.environment),
                    scope: context.scope,
                    parent,
                    caller: Subject.object(caller),
                    actors: [...context.caller.actors],
                    kind: "update",
                    requestId: context.requireRequestId(),
                    startedAt: context.now,
                    endedAt: context.now,
                    from,
                    edition: object.edition,
                    fields: { ...last, deletedAt: { before: null, after: removedAt } },
                    texts: [],
                    relations: [],
                    share: null,
                    changes: 1,
                    removedAt,
                    createdAt: context.now,
                    updatedAt: context.now,
                }),
            });
        }
    },

    /** Record a share of an object in a new revision: a grant, else a revoke. */
    async share(
        context: MethodCall,
        parent: ObjectReference,
        object: ObjectType,
        share: RevisionShare,
        from: LogPosition,
    ): Promise<void> {
        await context.write({
            table: revision.table,
            before: null,
            after: Table.complete(revision.table, {
                id: Identifier.create("revision", context.execution.store.environment),
                scope: context.scope,
                parent,
                caller: Subject.object(
                    present(context.caller.subject, "the author of a tracked change"),
                ),
                actors: [...context.caller.actors],
                kind: share.after === null ? "revoke" : "grant",
                requestId: context.requireRequestId(),
                startedAt: context.now,
                endedAt: context.now,
                from,
                edition: object.edition,
                fields: {},
                texts: [],
                relations: [],
                share,
                changes: 1,
                createdAt: context.now,
                updatedAt: context.now,
            }),
        });
    },

    /** Move the shares of a relationship to its new subject in the revisions that recorded them. */
    async claim(
        context: MethodCall,
        relationship: Relationship,
        previous: ObjectReference,
    ): Promise<void> {
        // read the grants since the relationship began
        const grants = await context.transaction.read(revision.table).findMany({
            where: {
                parent: relationship.object,
                kind: "grant",
                startedAt: { gte: relationship.createdAt },
            },
        });

        // replace the subject of each
        const { subject } = relationship;
        for (const each of grants) {
            const { share } = each;
            if (share !== null && Subject.same(share.subject, previous)) {
                await context.write({
                    table: revision.table,
                    before: each,
                    after: {
                        ...each,
                        share: { ...share, subject },
                        changes: each.changes + 1,
                        revision: each.revision + 1,
                        updatedAt: context.now,
                    },
                });
            }
        }
    },

    /** Record the values of an object that won a conflict. */
    async override(
        transaction: Transaction,
        change: {
            /** The object's type. */
            readonly object: ObjectType;
            /** The object. */
            readonly parent: ObjectReference;
            /** The author of the lost change, and who recorded it. */
            readonly caller: Pick<Caller, "subject" | "actors">;
            /** The request that recorded it. */
            readonly requestId: string;
            /** The lost and the kept value of each field. */
            readonly fields: Readonly<Record<string, FieldRevision>>;
            /** The time. */
            readonly now: number;
            /** The source of the identifier. */
            readonly environment: Pick<Environment, "clock" | "random">;
        },
    ): Promise<void> {
        // skip untracked objects, guarded and excepted fields
        const { object, parent, caller, requestId, now, environment } = change;
        const guarded = new Set(object.concealable(object.reading?.name));
        const { tracked } = object.declared;
        const excepted = new Set(tracked?.except);
        const fields = Object.entries(change.fields).filter(
            ([name]) => !guarded.has(name) && !excepted.has(name),
        );
        if (tracked === undefined || fields.length === 0) {
            return;
        }

        // write a closed revision
        await transaction.write({
            table: revision.table,
            before: null,
            after: Table.complete(revision.table, {
                id: Identifier.create("revision", environment),
                scope: parent.scope,
                parent,
                caller: Subject.object(present(caller.subject, "the author of an override")),
                actors: [...caller.actors],
                kind: "override",
                requestId,
                startedAt: now,
                endedAt: now,
                from: transaction.base,
                edition: object.edition,
                fields: Object.fromEntries(fields),
                texts: [],
                relations: [],
                share: null,
                changes: 1,
                createdAt: now,
                updatedAt: now,
            }),
        });
    },

    /**
     * Record a written difference in the history of each tracked object it changed.
     *
     * A method records its own call with `record`, but a difference has no call and no session.
     * It writes each revision once for any number of runs.
     */
    async recordDifference(
        store: ObjectStore,
        difference: DatabaseDifference,
        request: DifferenceRequest,
    ): Promise<void> {
        const edits = await editsOf(store, difference);
        for (const object of store.objects) {
            const { tracked } = object.declared;
            const { sqlName } = object.table[TABLE];
            if (tracked === undefined || !difference.tables.has(sqlName)) {
                continue;
            }

            // record the changed rows
            const edited = edits.get(sqlName) ?? new Map<string, ObjectEdit>();
            const write = async (rows: readonly RowDifference[]) => {
                // write the revisions of a batch
                const revisions = rows.map((each) =>
                    revisionOf(object, tracked, each, edited, request, store.environment.crypto),
                );
                const written = (await Promise.all(revisions)).filter((row) => row !== undefined);
                rows.forEach(({ row }) => edited.delete(schema.string().parse(row["id"])));
                if (written.length === 0) {
                    return;
                }

                // skip an object that the space deleted since, whose removal has its own revision
                await store.database.transaction(async (transaction) => {
                    // read the present ones
                    const id = object.table[TABLE].column("id");
                    const ids = written.map(({ parentId }) => parentId);
                    const stored = await transaction
                        .select({ id })
                        .from(object.table)
                        .where(inArray(id, ids));

                    // write the others
                    const existing = new Set(stored.map((each) => each.id));
                    const values = written.filter(({ parentId }) => existing.has(parentId));
                    if (values.length > 0) {
                        await transaction
                            .insert(revision.table)
                            .values(values)
                            .onConflictDoNothing();
                    }
                });
            };
            for await (const rows of batchesOf(difference.rows(object.table), BATCH_REVISIONS)) {
                await write(rows);
            }

            // record the objects whose texts or relations alone changed
            const ids = [...edited.keys()].map((id) => ({ id }));
            for await (const keys of batchesOf(ids, BATCH_REVISIONS)) {
                const rows = await store.database.get(object.table, keys);
                await write(rows.map((row) => ({ kind: "changed", row, base: row })));
            }
        }
    },

    /** Create the revision of an object that no call adds. */
    async addition(
        object: ObjectType,
        row: Row,
        request: DifferenceRequest,
        crypto: DigestCrypto,
    ): Promise<Select<typeof revision.table>> {
        // record every value of the object
        const { tracked } = object.declared;
        const definition = present(tracked, `the history of '${object.name}'`);
        const difference = { kind: "added", row } as const;
        const created = await revisionOf(
            object,
            definition,
            difference,
            new Map(),
            request,
            crypto,
        );

        return present(created, `the revision of '${object.name}'`);
    },

    /** Find the first object a permission reads through whose record decides it without history. */
    refusal(
        recorder: ObjectType,
        object: ObjectType,
        permission: string,
        served: {
            readonly objects: readonly ObjectType[];
            readonly authorizer: Authorizer;
            readonly followed: Set<string>;
        },
    ): TypeError | undefined {
        // follow each object's permission once
        const key = `${object.name}.${permission}`;
        if (served.followed.has(key)) {
            return undefined;
        }
        served.followed.add(key);

        // follow the expression's terms
        const types = [
            ...served.objects,
            ...served.objects.flatMap((candidate) => candidate.scopes),
        ];
        for (const term of object.terms(permission)) {
            // follow another permission of the same object
            if (term.kind === "permission") {
                const refused = TrackedHistory.refusal(recorder, object, term.name, served);
                if (refused !== undefined) {
                    return refused;
                }
            }
            // refuse a related type whose record decides the permission without history, then follow it
            else if (term.kind === "through") {
                const subjects = served.authorizer.schema.relation(
                    object.policy,
                    term.relation,
                ).subjects;
                const related = types.filter((candidate) =>
                    subjects.some(
                        (subject) =>
                            candidate.policy.definition.packageId === subject.packageId &&
                            candidate.policy.definition.name === subject.type,
                    ),
                );
                for (const target of new Set(related)) {
                    const refused =
                        target.isDecidedByRecord(term.permission) &&
                        target.table[TABLE].retention !== "history"
                            ? new TypeError(
                                  `object '${recorder.name}' records history but reads through '${target.name}', which has no history`,
                              )
                            : TrackedHistory.refusal(recorder, target, term.permission, served);
                    if (refused !== undefined) {
                        return refused;
                    }
                }
            }
        }

        return undefined;
    },

    /** Read the version of an object that a checkpoint or a revision names, as its reader. */
    async version(
        id: VersionId,
        types: readonly ObjectType[],
        authorization: Authorization,
        scope: string,
    ): Promise<ObjectVersion> {
        // refuse one the store lacks and one the caller may not read alike
        const { snapshot } = authorization;
        const readable = async <Named extends Row>(
            type: ObjectType,
            read: () => Promise<Named | undefined>,
        ): Promise<Named> => {
            // read it only where the store serves its type
            const isServed = types.some((served) => served.same(type));
            const row = isServed ? await read() : undefined;
            const { rows } = await authorization.filter(
                type,
                type.permission("read"),
                row === undefined ? [] : [type.table[TABLE].row(row)],
                { scope, snapshot },
            );
            if (row === undefined || rows.length === 0) {
                throw ObjectError.of("VERSION_NOT_FOUND", `${type.name} '${id}' not found`);
            }

            return row;
        };

        // read a checkpoint's position
        const named = CHECKPOINT_ID.safeParse(id);
        if (named.success) {
            const checkpoints = snapshot.read(checkpoint.table);
            const { parent, position } = await readable(checkpoint, () =>
                checkpoints.findFirst({ where: { id: named.data, scope } }),
            );

            return { parent, position };
        }

        // read where a revision ends, none for the latest
        const revisions = snapshot.read(revision.table);
        const { parent, startedAt } = await readable(revision, () =>
            revisions.findFirst({ where: { id: REVISION_ID.parse(id), scope } }),
        );
        const later = await revisions.findMany({
            where: { parent, startedAt: { gte: startedAt } },
            orderBy: { startedAt: "asc", id: "asc" },
        });

        return { parent, position: Revision.ends(later).get(id) };
    },

    /** Read a caller's latest revision on a call's object, absent if a log has none. */
    async latestRevision(
        context: MethodCall,
        where: { readonly parent: ObjectReference; readonly caller: ObjectReference },
        log: string,
    ) {
        // read the revisions that ended last
        const read = context.transaction.read(revision.table);
        const [newest] = await read.findMany({ where, orderBy: { endedAt: "desc" }, limit: 1 });
        if (newest === undefined) {
            return undefined;
        }
        const ended = await read.findMany({ where: { ...where, endedAt: newest.endedAt } });

        // read the one started last, without those of an imported file
        return ended
            .filter(({ from }) => from.log === log)
            .toSorted((one, other) => (LogPosition.isAfter(one.from, other.from) ? 1 : -1))
            .at(-1);
    },
};

/** The schema of a checkpoint's identifier. */
const CHECKPOINT_ID = schema.identifier("checkpoint");

/** The schema of a revision's identifier. */
const REVISION_ID = schema.identifier("revision");

/** A version of an object: its place in the log, none for the object as it stands. */
export interface ObjectVersion {
    /** The object. */
    readonly parent: ObjectReference;
    /** The position the object had the version at, undefined for the latest. */
    readonly position: LogPosition | undefined;
}

/** How long a caller's changes continue one revision after their last. */
const SESSION: Duration = { minutes: 10 };

/** List the texts and relations that a difference changed, by table and object. */
async function editsOf(
    store: ObjectStore,
    difference: DatabaseDifference,
): Promise<ReadonlyMap<string, Map<string, ObjectEdit>>> {
    // find the edit of an object
    const edits = new Map<string, Map<string, ObjectEdit>>();
    const editOf = (table: string, id: string): ObjectEdit => {
        // add an empty one for a new object
        const objects = edits.get(table) ?? new Map<string, ObjectEdit>();
        const edit = objects.get(id) ?? { texts: new Set(), relations: new Set() };
        edits.set(table, objects.set(id, edit));

        return edit;
    };

    // read the chunks of all texts once
    const tables = new Map(
        store.objects.map(({ typeReference, table }) => [
            canonicalize(typeReference),
            table[TABLE].sqlName,
        ]),
    );
    for await (const { row } of difference.rows(textChunkTable)) {
        const chunk = Table.record(textChunkTable, Table.completeRow(textChunkTable, row));
        const { packageId, type, id } = chunk.parent;
        const table = tables.get(canonicalize({ packageId, type }));
        if (table !== undefined) {
            editOf(table, id).texts.add(chunk.field);
        }
    }

    // read the rows of each type once for all owners
    for (const object of store.objects) {
        const owners = store.relations.owners(object);
        for await (const { row } of owners.length === 0 ? [] : difference.rows(object.table)) {
            for (const { owner, column, name } of owners) {
                const id = row[column];
                if (typeof id === "string") {
                    editOf(owner.table[TABLE].sqlName, id).relations.add(name);
                }
            }
        }
    }

    return edits;
}

/** Write the revision of a changed object, absent for a deleted or equal one. */
async function revisionOf(
    object: ObjectType,
    options: TrackedDefinition,
    difference: RowDifference,
    edits: ReadonlyMap<string, ObjectEdit>,
    { requestId, caller, time, from, kind: action }: DifferenceRequest,
    crypto: DigestCrypto,
): Promise<Select<typeof revision.table> | undefined> {
    // leave a deleted object, whose history is deleted with it
    const { kind, row } = difference;
    if (kind === "deleted") {
        return undefined;
    }

    // skip an object without a history
    const { [TABLE]: table } = object.table;
    if (!TrackedHistory.matches(options, object, table.record(row))) {
        return undefined;
    }

    // compare the row with the one before, equal for an object that comes back
    const base = kind === "added" ? row : difference.base;
    const before = table.record(base);
    const after = table.record({ ...base, ...row });
    const changed = object.changed(before, after);
    const { values } = TrackedHistory.values(options, { object, before, after, changed });
    const id = schema.string().parse(base["id"]);
    const scope = schema.string().parse(base["scope"]);
    const edit = kind === "changed" ? edits.get(id) : undefined;
    if (kind === "changed" && values.length === 0 && edit === undefined) {
        return undefined;
    }

    // derive the identifier from the request and the object
    const name = `${requestId}/${id}`;

    return Table.completeRow(
        revision.table,
        Table.values(revision.table, {
            id: await Identifier.hash("revision", REVISION_NAMESPACE, name, crypto),
            scope,
            parent: object.reference(scope, id),
            caller,
            actors: [],
            kind: action,
            requestId,
            startedAt: time,
            endedAt: time,
            from,
            edition: object.edition,
            fields: Object.fromEntries(values),
            texts: [...(edit?.texts ?? [])],
            relations: [...(edit?.relations ?? [])],
            share: null,
            changes: 1,
            createdAt: time,
            updatedAt: time,
        }),
    );
}
