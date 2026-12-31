import type { Permission } from "@destack/access";
import {
    Duration,
    type Identifier,
    type JsonObject,
    JsonValue,
    present,
    schema,
} from "@destack/schema";
import { type Call, RequestId } from "@destack/sync";
import { type Condition, TABLE, type Row, Table, LogPosition } from "@destack/db";
import type { Snapshot } from "@destack/db/database";
import { defineMethod, type Method } from "../method/method.ts";
import type { MethodCall } from "../method/call.ts";
import type { HistoryRelation } from "../query/query.ts";
import { Step } from "../method/step.ts";
import type { ObjectType } from "../object/object.ts";
import type { Procedure, ReplayFields, TargetFields } from "../method/procedure.ts";
import { type TraitPermission, type TraitBehavior, callableTrait } from "./trait.ts";
import type { IconName } from "@destack/icon";
import { type Message, t } from "@destack/locale";
import { ObjectError } from "../error/error.ts";
import { FieldRevision, REVISION_KINDS } from "../history/line.ts";
import { ReadMoment } from "../replica/replica.ts";
import { Transitions } from "./transition.ts";
import { Chunk } from "../text/chunk.ts";
import { TextEdit } from "../sequence/index.ts";
import { RecordSeries, RecordSeriesQuery, SeriesResult } from "../history/series.ts";

/**
 * The fields of a revision that a revert reads, as JSON.
 *
 * It repeats their types, since the declaration of `revision` imports the traits.
 */
const RevisionSession = schema.looseObject({
    kind: schema.enum(REVISION_KINDS),
    startedAt: schema.number(),
    from: LogPosition,
    edition: schema.number().int(),
    fields: schema.record(schema.string(), FieldRevision),
    texts: schema.array(schema.string()),
    relations: schema.array(schema.string()),
});

/** The tag of the tables whose history outlives their rows. */
export const PERMANENT = "retained";

/** The options of history tracking. */
export interface TrackedDefinition<
    Permissions extends string = string,
> extends TraitPermission<Permissions> {
    /** How long one revision continues after its last change, 10 minutes by default. */
    readonly session?: Duration;
    /** The fields without a history, such as the count of an issue's events. */
    readonly except?: readonly string[];
    /** The objects with a history, every object when absent. */
    readonly where?: Condition;
    /** Whether the history outlives a removed object, read by the managers of its scope. */
    readonly isPermanent?: boolean;
    /** Whether its changes notify nobody, as for the apps and settings of a space. */
    readonly isSilent?: boolean;
    /** What its entries in a history are, such as restores, the type itself by default. */
    readonly entries?: { readonly title: Message; readonly icon: IconName };
}

/** The methods history derives. */
export type TrackedMethodMap<History> = History extends TrackedDefinition
    ? {
          readonly revert: Method<{
              kind: "revert";
              permission: History["by"];
              output: typeof Reversion;
              mutates: true;
          }>;
          readonly series: Method<{
              kind: "series";
              permission: "read";
              output: typeof SeriesResult;
              mutates: false;
          }>;
      }
    : {};

/** The procedures history derives. */
export type TrackedProcedures<Object extends ObjectType> = {
    revert: Procedure<
        schema.Union<
            [
                schema.Object<TargetFields<Object> & ReplayFields<Object> & MomentField>,
                schema.Object<TargetFields<Object> & ReplayFields<Object> & RevisionField>,
                schema.Object<TargetFields<Object> & ReplayFields<Object> & RequestField>,
            ]
        >,
        typeof Reversion
    >;
    series: Procedure<
        schema.Object<TargetFields<Object> & (typeof RecordSeriesQuery)["shape"]>,
        typeof SeriesResult
    >;
};

/** The result of a revert: the edits undoing its text, its relations, and what it left. */
export const Reversion = schema.object({
    /** The edits undoing the revert, in order, by text field. */
    inverse: schema.record(schema.string(), schema.array(TextEdit)),
    /** The relations whose objects the revert returned to the position. */
    relations: schema.array(schema.string()),
    /** The fields and relations it left: changed since, refused, or unable to return. */
    left: schema.array(schema.string()),
});
/** The result of a revert: the edits undoing its text, its relations, and what it left. */
export type Reversion = schema.Infer<typeof Reversion>;

/** The schema of a revision's identifier. */
const REVISION_ID = schema.identifier("revision");

/** The input field with the moment an object is reverted to. */
type MomentField = { readonly at: typeof ReadMoment };

/** The input field with the revision to take back. */
type RevisionField = { readonly of: typeof REVISION_ID };

/** The input field with the request whose revision to take back. */
type RequestField = { readonly request: typeof RequestId.schema };

/** Objects recording their history, grouped into revisions. */
const trackedTrait: TraitBehavior<TrackedDefinition> = {
    key: "tracked",
    storages: ["durable"],
    options: (definition) => definition.tracked,
    columns: () => ({}),
    constraints: () => [],
    tags: ({ isPermanent }) => (isPermanent === true ? [PERMANENT] : []),
    methods: (options) => ({
        revert: Tracked.revert(options.by),
        series: Tracked.series(),
    }),
    validate: (options, object) => {
        // require a valid session
        if (options.session !== undefined) {
            Duration.require(options.session, `history session of ${object.name}`);
        }

        // require fields of the object
        const unknown = options.except?.find((name) => !Object.hasOwn(object.fields, name));
        if (unknown !== undefined) {
            throw new TypeError(
                `history of '${object.name}' is invalid: '${unknown}' in except is not a field`,
            );
        }
    },
};

/** Record objects' history, grouped into revisions. */
export const tracked = callableTrait("tracked", trackedTrait);

/** The history of tracked objects: reverting them and reading them over time. */
export const Tracked = {
    /** Read a rollup of an object at each step's end, from its related objects' history. */
    series(): Method {
        return defineMethod<{
            kind: "series";
            permission: "read";
            output: typeof SeriesResult;
            mutates: false;
        }>({
            title: t.context("action")`Read series`,
            kind: "series",
            permission: "read",
            mutates: false,
            target: "object",
            result: "value",
            procedure: (_name, schemas) => ({
                route: { method: "POST", path: "/{id}/series" },
                input: schemas.target.extend(RecordSeriesQuery.shape),
                output: SeriesResult,
            }),
            handler: (context) => RecordSeries.replay(context),
        });
    },

    /** Revert an object to a position, or one of its revisions alone. */
    revert(permission: string): Method {
        return defineMethod<{
            kind: "revert";
            permission: string;
            output: typeof Reversion;
            mutates: true;
        }>({
            title: t.context("action")`Restore`,
            kind: "revert",
            permission,
            mutates: true,
            isPredicted: false,
            target: "object",
            result: "value",
            procedure: (_name, schemas) => ({
                route: { method: "POST", path: "/{id}/revert" },
                input: schema.union([
                    schemas.target.extend({ ...schemas.replay, at: ReadMoment }),
                    schemas.target.extend({ ...schemas.replay, of: REVISION_ID }),
                    schemas.target.extend({ ...schemas.replay, request: RequestId.schema }),
                ]),
                output: Reversion,
            }),
            handler: async (context) => {
                // revert one revision
                const { at, of, request } = context.input;
                if (of !== undefined) {
                    return await Tracked.revertRevision(context, { id: REVISION_ID.parse(of) });
                }
                // revert the revision a request wrote
                else if (request !== undefined) {
                    const requestId = RequestId.schema.parse(request);

                    return await Tracked.revertRevision(context, { requestId });
                }

                // revert to the position the store read, none for the latest version
                return at === undefined
                    ? { inverse: {}, relations: [], left: [] }
                    : await Tracked.revertTo(context, LogPosition.parse(at));
            },
            inverse: (step) => Tracked.inverse(step),
        });
    },

    /** Revert an object's fields, texts and relations to a position. */
    async revertTo(
        context: MethodCall<{ readonly table: Table }, unknown>,
        at: LogPosition,
    ): Promise<Reversion> {
        // read the object then and now
        const { object } = context;
        const snapshot = context.transaction.database.log.at(at);
        const reading = present(object.reading, `the read permission of ${object.name}`);
        const row = await Tracked.earlier(context, reading, snapshot);
        const target: Row = context.target;
        const earlier = object.table[TABLE].encodeRecord(row);
        const current = object.table[TABLE].encodeRecord(target);

        // take the changed fields history has, and leave those the caller may not write
        const changed = Tracked.revertible(object).filter(
            (name) => earlier[name] !== undefined && !Step.same(earlier[name], current[name]),
        );
        const writable = await context.authorization.writable(object, target, changed);
        const changes = Object.fromEntries(
            writable.map((name) => [name, earlier[name] ?? null] as const),
        );

        // write the fields, texts and relations back
        return await Tracked.write(context, snapshot, {
            changes,
            texts: object.text,
            relations: context.execution.store.relations.history(object).map(({ name }) => name),
            left: changed.filter((name) => !writable.includes(name)),
        });
    },

    /** Revert one revision: write what stood before it where nothing changed it since. */
    async revertRevision(
        context: MethodCall<{ readonly table: Table }, unknown>,
        where: { readonly id: Identifier<"revision"> } | { readonly requestId: string },
    ): Promise<Reversion> {
        // read the revision, one of this object's changes
        const { object } = context;
        const { store } = context.execution;
        const { object: revision } = store.relations.related(object, "revisions");
        const revisions = context.transaction.read(revision.table);
        const parent = object.parentOf(object, context.id);
        const row = await revisions.findFirst({ where: { ...where, parent } });
        if (row === undefined) {
            const missing = "id" in where ? where.id : where.requestId;
            throw ObjectError.of("OBJECT_NOT_FOUND", `revision '${missing}' not found`);
        }
        const id = REVISION_ID.parse(row["id"]);
        const stored = RevisionSession.parse(revision.table[TABLE].encodeRecord(row));
        const session = { ...stored, ...object.upgradeRevision(stored) };

        // refuse one without a method that takes it back
        const refusal = ObjectError.of(
            "REQUEST_CONFLICT",
            `cannot revert revision '${id}': it left nothing to take back`,
        );
        const inverse = object.inverse(session);
        if (inverse === undefined) {
            throw refusal;
        }
        // take back a creation or a phase by the method for it, as the caller
        else if (object.method(inverse).kind !== "revert") {
            await context.mutate(context.caller, [
                object.call(inverse, object.target({ scope: context.scope, id: context.id })),
            ]);

            return { inverse: {}, relations: [], left: [] };
        }

        // report whether the log still reaches a position, as an imported file has another log
        const { log } = context.transaction.database;
        const head = await log.position();
        const isReached = ({ from }: { readonly from: LogPosition }) =>
            from.log === head.log && from.epoch === head.epoch;

        // find the texts and relations that other revisions changed since, unless undone
        const others = await revisions.findMany({
            where: { parent, endedAt: { gte: session.startedAt }, id: { ne: id } },
        });
        const sessions = others
            .map((other) => RevisionSession.parse(revision.table[TABLE].encodeRecord(other)))
            .filter(isReached)
            .toSorted((left, right) => (LogPosition.isAfter(left.from, right.from) ? 1 : -1));
        const relatives = store.relations.history(object);
        const later = new Set<string>();
        for (const name of [...session.texts, ...session.relations]) {
            // leave one from before an import
            if (!isReached(session)) {
                later.add(name);
                continue;
            }

            // compare it with the snapshot before the first of them, unless that began earlier
            const first = sessions.find(
                ({ texts, relations }) => texts.includes(name) || relations.includes(name),
            );
            if (first !== undefined) {
                const isEqual =
                    LogPosition.isAfter(first.from, session.from) &&
                    (await Tracked.isEqual(
                        context,
                        relatives.find((relation) => relation.name === name) ?? name,
                        context.transaction.database.log.at(first.from),
                    ));
                if (!isEqual) {
                    later.add(name);
                }
            }
        }

        // take the fields and texts the caller sees
        const { authorization, target } = context;
        const names = [...Object.keys(session.fields), ...session.texts];
        const visible = new Set(await authorization.visible(object, target, names));
        const fields = Object.entries(session.fields).filter(([name]) => visible.has(name));
        const shown = session.texts.filter((name) => visible.has(name));

        // take what stands as the revision left it, of the texts those the caller edits
        const { changes, left } = await Tracked.readBefore(context, Object.fromEntries(fields));
        const editable = await authorization.editable(object, target);
        const texts = shown.filter((name) => !later.has(name) && editable.includes(name));
        const relations = session.relations.filter((name) => !later.has(name));
        if (Object.keys(changes).length === 0 && texts.length + relations.length === 0) {
            throw refusal;
        }

        // write it back
        return await Tracked.write(context, context.transaction.database.log.at(session.from), {
            changes,
            texts,
            relations,
            left: [
                ...left,
                ...shown.filter((name) => !texts.includes(name)),
                ...session.relations.filter((name) => !relations.includes(name)),
            ],
        });
    },

    /** Decide whether an object's text, or its objects of a relation, equal those in a snapshot. */
    async isEqual(
        context: MethodCall<{ readonly table: Table }, unknown>,
        compared: string | HistoryRelation,
        snapshot: Snapshot,
    ): Promise<boolean> {
        // compare the object's one text, or every field and text of its related objects
        const { scope, id, object } = context;
        const { type, where, fields, texts } =
            typeof compared === "string"
                ? { type: object, where: { scope, id }, fields: [], texts: [compared] }
                : {
                      type: compared.type,
                      where: { scope, [compared.reference]: { id } },
                      fields: compared.type.written,
                      texts: compared.type.text,
                  };

        // compare which objects there are
        const view = context.transaction.view();
        const earlier = Tracked.byId(await snapshot.read(type.table).findMany({ where }));
        const current = Tracked.byId(await view.read(type.table).findMany({ where }));
        if (earlier.size !== current.size) {
            return false;
        }

        // compare each object's fields, then its texts
        const encode = (row: Row | undefined) => row && type.table[TABLE].encodeRecord(row);
        for (const [key, row] of earlier) {
            const [before, after] = [encode(row), encode(current.get(key))];
            if (
                after === undefined ||
                fields.some((name) => !Step.same(before?.[name], after[name]))
            ) {
                return false;
            }
            for (const field of Step.same(before, after) ? [] : texts) {
                const reference = type.reference(scope, key);
                const version = await Chunk.sequence(snapshot, scope, reference, field);
                const text = await Chunk.sequence(view, scope, reference, field);
                if (text.restore(version).length > 0) {
                    return false;
                }
            }
        }

        return true;
    },

    /** List the fields a revert writes: those history has and any reader sees. */
    revertible(object: ObjectType): readonly string[] {
        const skipped = new Set([
            ...object.concealable(object.reading?.name),
            ...object.sensitive,
            ...(object.declared.tracked?.except ?? []),
        ]);

        return object.written.filter((name) => !skipped.has(name));
    },

    /** Read the values before a revision of the fields unchanged since, and the other fields. */
    async readBefore(
        context: MethodCall<{ readonly table: Table }, unknown>,
        fields: Readonly<Record<string, FieldRevision>>,
    ): Promise<{ readonly changes: JsonObject; readonly left: readonly string[] }> {
        // compare each written field with its value now
        const { object } = context;
        const target: Row = context.target;
        const writable = await context.authorization.writable(
            object,
            target,
            Tracked.revertible(object),
        );
        const current = object.table[TABLE].encodeRecord(target);
        const written = Object.entries(fields).filter(([name]) => object.updated.includes(name));
        const changes: Record<string, JsonValue> = {};
        const left: string[] = [];
        for (const [name, value] of written) {
            // leave a field the caller may not write
            const now = current[name] ?? null;
            if (!writable.includes(name)) {
                left.push(name);
            }
            // take back each key of an object's value on its own
            else if (object.fields[name]?.patch !== undefined) {
                const merged = revertKeys(value, now);
                left.push(...merged.left.map((key) => `${name}.${key}`));
                if (!Step.same(merged.value, now)) {
                    changes[name] = merged.value;
                }
            }
            // take back a whole value unchanged since
            else if (Step.same(value.after, now)) {
                changes[name] = value.before;
            } else {
                left.push(name);
            }
        }

        return { changes, left };
    },

    /** Write fields, and return texts and relations to a position, as the caller may. */
    async write(
        context: MethodCall<{ readonly table: Table }, unknown>,
        snapshot: Snapshot,
        reversion: {
            /** The encoded value of each field to write. */
            readonly changes: JsonObject;
            /** The text fields to return. */
            readonly texts: readonly string[];
            /** The relations to return. */
            readonly relations: readonly string[];
            /** The fields and relations to leave. */
            readonly left: readonly string[];
        },
    ): Promise<Reversion> {
        // refuse an object whose phase refuses changes
        const target: Row = context.target;
        const { lifecycle } = context.object;
        if (lifecycle.isLocked(target, context.now)) {
            throw context.object.refusal(context.id, lifecycle.phase(target, context.now));
        }

        // return each text the caller reads and writes to the position, as edits that merge
        const { changes, texts } = reversion;
        const reference = context.reference();
        const view = context.transaction.view();
        const inverse: Record<string, TextEdit[]> = {};
        const editable = await context.authorization.editable(context.object, target);
        for (const field of editable.filter((name) => texts.includes(name))) {
            const version = await Chunk.sequence(snapshot, context.scope, reference, field);
            const text = await Chunk.sequence(view, context.scope, reference, field);
            const edits = text.restore(version);
            if (edits.length > 0) {
                inverse[field] = await Chunk.apply(context, context.id, field, edits);
            }
        }

        // return each relation's objects to the position
        const relations: string[] = [];
        const left = [...reversion.left];
        for (const relation of context.execution.store.relations.history(context.object)) {
            if (reversion.relations.includes(relation.name)) {
                const { isChanged, isLeft } = await Tracked.revertRelation(
                    context,
                    relation,
                    snapshot,
                );
                relations.push(...(isChanged ? [relation.name] : []));
                left.push(...(isLeft ? [relation.name] : []));
            }
        }

        // move each state back only as a transition does
        for (const name of Object.keys(changes).filter((each) =>
            context.object.states.includes(each),
        )) {
            await Transitions.require(context, name, schema.string().parse(changes[name]), false);
        }

        // write the fields, and answer the edits undoing the texts
        if (Object.keys(changes).length > 0) {
            await context.update(changes);
        }

        return { inverse, relations, left };
    },

    /** Undo a reversion: its fields unchanged since and its texts, or its whole revision. */
    inverse(step: Step): readonly Call[] | undefined {
        // refuse a result of an earlier engine
        const current = step.current;
        const { data: reversion } = Reversion.safeParse(step.result);
        if (current === undefined || reversion === undefined) {
            return undefined;
        }

        // take back the revision that returned related objects
        const { request } = step;
        if (reversion.relations.length > 0) {
            const call =
                request === undefined
                    ? undefined
                    : Step.call(step, "revert", { ...Step.target(step), request });

            return call === undefined ? undefined : [call];
        }

        // find the fields unchanged since
        const restored = Object.fromEntries(
            step.object.written
                .filter((name) => !Step.same(step.before?.[name], step.after?.[name]))
                .filter((name) => Step.same(current[name], step.after?.[name]))
                .map((name) => [name, step.before?.[name] ?? null]),
        );

        // update them, refusing a state moved back off its transitions
        const fields = Object.keys(restored);
        const update =
            fields.length === 0
                ? undefined
                : Step.call(step, "update", { ...Step.target(step), ...restored });
        if (fields.length > 0 && (update === undefined || !Step.isReversible(step, fields))) {
            return undefined;
        }

        // apply each text field's recorded inverse edits
        const texts = Object.entries(reversion.inverse).map(([field, edits]) =>
            Step.call(step, "edit", { ...Step.target(step), field, edits }),
        );
        if (texts.includes(undefined)) {
            return undefined;
        }
        const calls = [update, ...texts].filter((call) => call !== undefined);

        return calls.length === 0 ? undefined : calls;
    },

    /** Return a relation's objects to a position, reporting whether any changed or were left. */
    async revertRelation(
        context: MethodCall<{ readonly table: Table }, unknown>,
        relation: HistoryRelation,
        snapshot: Snapshot,
    ): Promise<{ readonly isChanged: boolean; readonly isLeft: boolean }> {
        // read the owner's related objects then and now, by identifier
        const where = { scope: context.scope, [relation.reference]: { id: context.id } };
        const table = relation.type.table;
        const earlier = await snapshot.read(table).findMany({ where });
        const current = await context.transaction.read(table).findMany({ where });
        const [then, now] = [Tracked.byId(earlier), Tracked.byId(current)];

        // remove the objects added since, without those moved here from another owner
        const recent = [...now].filter(([id]) => !then.has(id));
        const ids = recent.map(([id]) => id);
        const moved = await Tracked.moved(context, relation, snapshot, ids);
        const added = recent.filter(([id]) => !moved.has(id)).map(([, row]) => row);
        await context.write(...added.map((row) => ({ table, before: row, after: null })));

        // read each object as it stood, without those that cannot return
        let writable = [...then].map(([id, row]) => ({
            table,
            before: now.get(id) ?? null,
            after: row,
        }));
        for (let conflicts = writable; conflicts.length > 0;) {
            const cleared = await context.clearTargets(relation.type, writable);
            conflicts = [...(await context.transaction.conflicts(table, cleared))];
            writable = cleared.filter((change) => !conflicts.includes(change));
        }
        const returned = Tracked.byId(writable.map(({ after }) => after));

        // put back each removed object, and each changed one
        const encode = (row: Row) => table[TABLE].encodeRecord(row);
        const writes = [...returned].flatMap(([id, row]) => {
            // compare it with the object that stands
            const standing = now.get(id);
            const isChanged = relation.type.written.some(
                (name) =>
                    standing === undefined || !Step.same(encode(row)[name], encode(standing)[name]),
            );

            // stamp the call's time and author
            const target = standing ?? row;
            const stamped = context.with({ object: relation.type, id, target });
            const after = { ...row, ...stamped.revised({}) };

            return isChanged ? [{ table, before: standing ?? null, after }] : [];
        });
        await context.write(...writes);

        // return each text the caller reads and writes of the objects that stood then
        const view = context.transaction.view();
        const owned = context.with({ object: relation.type });
        let isTextChanged = false;
        for (const [id, row] of returned) {
            const reference = relation.type.reference(context.scope, id);
            for (const field of await context.authorization.editable(relation.type, row)) {
                const version = await Chunk.sequence(snapshot, context.scope, reference, field);
                const text = await Chunk.sequence(view, context.scope, reference, field);
                const edits = text.restore(version);
                if (edits.length > 0) {
                    await Chunk.apply(owned, id, field, edits);
                    isTextChanged = true;
                }
            }
        }

        return {
            isChanged: added.length + writes.length > 0 || isTextChanged,
            isLeft: returned.size < then.size || moved.size > 0,
        };
    },

    /**
     * Find the related objects of an owner that another one had at a position or since.
     *
     * An object without a logged creation counts as one of them.
     */
    async moved(
        context: MethodCall<{ readonly table: Table }, unknown>,
        relation: HistoryRelation,
        snapshot: Snapshot,
        ids: readonly string[],
    ): Promise<ReadonlySet<string>> {
        // read nothing for no objects
        const { table } = relation.type;
        const { log } = context.transaction.database;
        const { sequence } = present(snapshot.position, "the position of a revert");
        if (ids.length === 0) {
            return new Set();
        }

        // read each object as created since, or else as it stood at the position
        const keys = ids.map((id) => ({ id }));
        const head = await log.position();
        const [created, standing] = await Promise.all([
            log.created(table, keys, {
                scope: context.scope,
                after: sequence,
                through: head.sequence,
            }),
            snapshot.select(
                table,
                ["id"],
                ids.map((id) => [id]),
            ),
        ]);
        const earlier = Tracked.byId([...created, ...standing]);

        // list those whose first owner is another one or unknown
        return new Set(ids.filter((id) => earlier.get(id)?.[relation.column] !== context.id));
    },

    /** Index rows by their identifiers. */
    byId(rows: readonly Row[]): Map<string, Row> {
        return new Map(rows.map((row) => [schema.string().parse(row["id"]), row]));
    },

    /** Read the call's object in a snapshot, readable by the caller then and now. */
    earlier(
        context: MethodCall<{ readonly table: Table }, unknown>,
        permission: Permission,
        snapshot: Snapshot,
    ): Promise<Row> {
        return context.authorization.readIn(context, context.id, snapshot, permission);
    },
};

/** Revert the keys of an object's value that stand as a revision left them. */
function revertKeys(
    { before, after }: FieldRevision,
    current: JsonValue,
): { readonly value: JsonObject; readonly left: readonly string[] } {
    // find the keys the revision changed
    const [earlier, later, now] = [before, after, current].map((value) =>
        JsonValue.object(value ?? {}),
    );
    const keys = [...new Set([...Object.keys(earlier ?? {}), ...Object.keys(later ?? {})])];
    const changed = keys.filter((key) => !Step.same(earlier?.[key], later?.[key]));

    // write each key back, removing one the revision added
    const isLeft = (key: string) => !Step.same(later?.[key], now?.[key]);
    const returned = changed.filter((key) => !isLeft(key));
    const value = {
        ...Object.fromEntries(Object.entries(now ?? {}).filter(([key]) => !returned.includes(key))),
        ...Object.fromEntries(
            returned.flatMap((key) => {
                const own = earlier?.[key];

                return own === undefined || own === null ? [] : [[key, own] as const];
            }),
        ),
    };

    return { value, left: changed.filter(isLeft) };
}
