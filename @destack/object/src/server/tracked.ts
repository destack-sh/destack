import type { Caller } from "@destack/access";
import type { Authorizer } from "@destack/access/authorizer";
import type { Authorization } from "./authorization.ts";
import { ObjectError } from "../error/error.ts";
import { canonicalize, Duration, Identifier, present, schema } from "@destack/schema";
import { type ObjectReference, Subject } from "@destack/sync";
import { TABLE, Table, LogPosition, type Row } from "@destack/db";
import type { Transaction } from "@destack/db/database";
import type { Environment } from "@destack/environment";
import type { MethodCall } from "../method/call.ts";
import type { ObjectType } from "../object/object.ts";

import type { VersionId } from "../replica/replica.ts";
import type { TrackedDefinition } from "../trait/tracked.ts";
import { checkpoint } from "../history/checkpoint.ts";
import { Revision, revision } from "../history/revision.ts";
import type { FieldRevision, RevisionKind, RevisionShare } from "../history/line.ts";

/** The history of tracked objects: its required reads and the revisions changes record. */
export const TrackedHistory = {
    /** List each tracked object whose activities nothing serves or whose reads lack history. */
    refusals(
        objects: readonly ObjectType[],
        authorizer: Authorizer,
    ): { readonly object: ObjectType; readonly error: TypeError }[] {
        return objects.flatMap((recorder) => {
            // skip an object whose log does not keep its history
            const isContent = Object.values(recorder.leaves).some((field) => field.isContent);
            if (recorder.declared.tracked === undefined && !isContent) {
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
        else if (context.method.kind === "revert" && context.input["of"] === undefined) {
            return "revert";
        }
        // update it otherwise
        else {
            return "update";
        }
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
            readonly contents: readonly string[];
            readonly from: LogPosition;
        },
    ): Promise<void> {
        // read each changed field's values as JSON, the text fields apart, skipping a field left as it was
        const { object, parent } = change;
        const excepted = new Set(options.except);
        const changed = change.changed.filter((name) => !excepted.has(name));
        const encode = (row: Row | undefined) =>
            row === undefined ? {} : object.table[TABLE].encodeRecord(row);
        const before = encode(change.before);
        const after = encode(change.after);
        const texts = changed.filter((name) => object.text.includes(name));
        const guarded = new Set(object.concealable(object.reading?.name));
        const values = changed
            .filter(
                (name) =>
                    !texts.includes(name) &&
                    !guarded.has(name) &&
                    object.table[TABLE].columns[name]?.definition.encryption === undefined,
            )
            .map(
                (name) =>
                    [name, { before: before[name] ?? null, after: after[name] ?? null }] as const,
            )
            .filter(([, value]) =>
                change.before === undefined
                    ? value.after !== null
                    : canonicalize(value.before) !== canonicalize(value.after),
            );

        // skip a call that changed only shares
        const kind = TrackedHistory.kind(context, change.before);
        const isUnchanged =
            values.length === 0 && texts.length === 0 && change.contents.length === 0;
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
            ? await TrackedHistory.latestRevision(context, options, { parent, caller })
            : undefined;

        // continue a revision of this transaction
        const isSameTransaction =
            latest !== undefined && canonicalize(latest.from) === canonicalize(change.from);

        // tell a change of phase, such as a move to the trash, from an edit
        const marksOf = (names: readonly string[]) =>
            object.recordedMarks.filter((mark) => names.includes(mark));
        const marks = marksOf(values.map(([name]) => name));
        const latestMarks = marksOf(Object.keys(latest?.fields ?? {}));

        // continue a recent update by the same actors with another of one phase or none
        const session = Duration.milliseconds(options.session ?? SESSION);
        const isSession =
            latest !== undefined &&
            kind === "update" &&
            context.method.kind !== "revert" &&
            canonicalize(marks) === canonicalize(latestMarks) &&
            latest.kind === "update" &&
            latest.endedAt > context.now - session &&
            canonicalize(latest.actors) === canonicalize(actors);

        // continue the revision
        if (latest !== undefined && (isSameTransaction || isSession)) {
            const upgraded = object.upgradeRevision(latest);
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
            const contents = [...new Set([...latest.contents, ...change.contents])];

            // remove an update session whose changes undo each other
            const isUndone =
                latest.kind === "update" &&
                Object.keys(fields).length === 0 &&
                continuedTexts.length === 0 &&
                contents.length === 0;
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
                          contents,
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
                    contents: change.contents,
                    share: null,
                    changes: 1,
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
                contents: [],
                share,
                changes: 1,
                createdAt: context.now,
                updatedAt: context.now,
            }),
        });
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
                contents: [],
                share: null,
                changes: 1,
                createdAt: now,
                updatedAt: now,
            }),
        });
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

    /** Read a caller's latest revision on a call's object, absent before its first. */
    async latestRevision(
        context: MethodCall,
        options: TrackedDefinition,
        where: { readonly parent: ObjectReference; readonly caller: ObjectReference },
    ) {
        // read the revisions that ended last
        const read = context.transaction.read(revision.table);
        const [newest] = await read.findMany({ where, orderBy: { endedAt: "desc" }, limit: 1 });
        if (newest === undefined) {
            return undefined;
        }
        const ended = await read.findMany({ where: { ...where, endedAt: newest.endedAt } });

        // take the one started last
        return ended.reduce((later, each) =>
            LogPosition.isAfter(each.from, later.from) ? each : later,
        );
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
