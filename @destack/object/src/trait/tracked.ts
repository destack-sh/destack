import type { Permission } from "@destack/access";
import { Duration, present, schema } from "@destack/schema";
import { TABLE, type Row, Table, LogPosition } from "@destack/db";
import type { Snapshot } from "@destack/db/database";
import { defineMethod, type Method } from "../method/method.ts";
import type { MethodCall } from "../method/call.ts";
import type { Content } from "../query/query.ts";
import { Step } from "../method/step.ts";
import type { ObjectType } from "../object/object.ts";
import type { Procedure, ReplayFields, TargetFields } from "../method/procedure.ts";
import { type TraitPermission, type TraitBehavior, callableTrait } from "./trait.ts";
import { t } from "@destack/locale";
import { Transitions } from "./transition.ts";
import { Chunk } from "../text/chunk.ts";
import { TextEdit } from "../sequence/index.ts";
import { RecordSeries, RecordSeriesQuery, SeriesResult } from "../history/series.ts";

/** The options of history tracking. */
export interface TrackedDefinition<
    Permissions extends string = string,
> extends TraitPermission<Permissions> {
    /** How long one revision continues after its last change, 10 minutes by default. */
    readonly session?: Duration;
    /** The inverse relations whose objects belong to the object's history, such as shapes. */
    readonly contents?: readonly string[];
    /** The fields without a history, such as the count of an issue's events. */
    readonly except?: readonly string[];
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
        schema.Object<TargetFields<Object> & ReplayFields<Object> & PositionField>,
        typeof Reversion
    >;
    series: Procedure<
        schema.Object<TargetFields<Object> & (typeof RecordSeriesQuery)["shape"]>,
        typeof SeriesResult
    >;
};

/** The result of a revert: the edits undoing its text, and the contents it returned. */
export const Reversion = schema.object({
    /** The edits undoing the revert, in order, by text field. */
    inverse: schema.record(schema.string(), schema.array(TextEdit)),
    /** The content relations whose objects the revert returned to the position. */
    contents: schema.array(schema.string()),
});
/** The result of a revert: the edits undoing its text, and the contents it returned. */
export type Reversion = schema.Infer<typeof Reversion>;

/** The input field with the log position an object is read or reverted at. */
type PositionField = { readonly at: typeof LogPosition };

/** Objects recording their history, grouped into revisions. */
const trackedTrait: TraitBehavior<TrackedDefinition> = {
    key: "tracked",
    storages: ["durable"],
    options: (definition) => definition.tracked,
    columns: () => ({}),
    constraints: () => [],
    methods: (options) => ({ revert: Tracked.revert(options.by), series: Tracked.series() }),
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

    /** Revert an object's fields and texts to a position. */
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
                input: schemas.target.extend({ ...schemas.replay, at: LogPosition }),
                output: Reversion,
            }),
            handler: async (context) => {
                // write back the changed fields the history records, sensitive ones being unlogged
                const snapshot = context.transaction.database.log.at(
                    LogPosition.parse(context.input["at"]),
                );
                const row = await Tracked.earlier(
                    context,
                    present(
                        context.object.reading,
                        `the read permission of ${context.object.name}`,
                    ),
                    snapshot,
                );
                const target: Row = context.target;
                const earlier = context.object.table[TABLE].encodeRecord(row);
                const current = context.object.table[TABLE].encodeRecord(target);
                const guarded = new Set(context.object.concealable(context.object.reading?.name));
                const sensitive = new Set(context.object.sensitive);
                const excepted = new Set(context.object.declared.tracked?.except);
                const changes = Object.fromEntries(
                    context.object.written.flatMap((name) => {
                        // leave guarded fields, such as who has access, to their own permission,
                        //  and those without a history
                        const isGuarded =
                            guarded.has(name) ||
                            context.object.fields[name]?.access?.write !== undefined;
                        if (isGuarded || sensitive.has(name) || excepted.has(name)) {
                            return [];
                        }
                        const value = earlier[name];

                        return value === undefined || Step.same(value, current[name])
                            ? []
                            : [[name, value] as const];
                    }),
                );

                // return each text the caller reads and writes to the position, as edits that merge
                const reference = context.reference();
                const view = context.transaction.view();
                const inverse: Record<string, TextEdit[]> = {};
                for (const field of await context.authorization.editable(context.object, target)) {
                    const version = await Chunk.sequence(snapshot, context.scope, reference, field);
                    const text = await Chunk.sequence(view, context.scope, reference, field);
                    const edits = text.restore(version);
                    if (edits.length > 0) {
                        inverse[field] = await Chunk.apply(context, context.id, field, edits);
                    }
                }

                // return each content's objects to the position
                const contents: string[] = [];
                for (const content of context.execution.store.relations.contents(context.object)) {
                    if (await Tracked.revertContents(context, content, snapshot)) {
                        contents.push(content.relation);
                    }
                }

                // move each state back only as a transition does
                for (const name of Object.keys(changes).filter((each) =>
                    context.object.states.includes(each),
                )) {
                    await Transitions.require(
                        context,
                        name,
                        schema.string().parse(changes[name]),
                        false,
                    );
                }

                // write the fields, and answer the edits undoing the texts
                if (Object.keys(changes).length > 0) {
                    await context.update(changes);
                }

                return { inverse, contents };
            },
            inverse: (step) => {
                // restore reverted fields unchanged since, each state only along a transition back
                const current = step.current;
                if (
                    current === undefined ||
                    step.result === undefined ||
                    Reversion.parse(step.result).contents.length > 0
                ) {
                    return undefined;
                }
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
                if (
                    fields.length > 0 &&
                    (update === undefined || !Step.isReversible(step, fields))
                ) {
                    return undefined;
                }

                // apply each text field's recorded inverse edits
                const texts = Object.entries(Reversion.parse(step.result).inverse).map(
                    ([field, edits]) =>
                        Step.call(step, "edit", { ...Step.target(step), field, edits }),
                );
                if (texts.includes(undefined)) {
                    return undefined;
                }
                const calls = [update, ...texts].filter((call) => call !== undefined);

                return calls.length === 0 ? undefined : calls;
            },
        });
    },

    /** Return a content relation's objects to a position, reporting whether any changed. */
    async revertContents(
        context: MethodCall<{ readonly table: Table }, unknown>,
        content: Content,
        snapshot: Snapshot,
    ): Promise<boolean> {
        // read the owner's scoped contents then and now, by identifier
        const where = { scope: context.scope, [content.reference]: { id: context.id } };
        const table = content.type.table;
        const earlier = await snapshot.read(table).findMany({ where });
        const current = await context.transaction.read(table).findMany({ where });
        const [then, now] = [Tracked.byId(earlier), Tracked.byId(current)];

        // remove the contents added since
        const writes: { readonly before: Row | null; readonly after: Row | null }[] = [];
        for (const [id, row] of now) {
            if (!then.has(id)) {
                writes.push({ before: row, after: null });
            }
        }

        // put back each removed content, and each changed one as it stood
        const encode = (row: Row) => table[TABLE].encodeRecord(row);
        for (const [id, row] of then) {
            const standing = now.get(id);
            const changed = content.type.written.filter(
                (name) =>
                    standing === undefined || !Step.same(encode(row)[name], encode(standing)[name]),
            );
            const stamped = context.with({ object: content.type, id, target: standing ?? row });
            if (changed.length > 0) {
                writes.push({
                    before: standing ?? null,
                    after: { ...row, ...stamped.revised({}) },
                });
            }
        }

        // write the contents back
        for (const write of writes) {
            await context.write({ table, ...write });
        }

        // return each text the caller reads and writes of the contents that stood then
        const view = context.transaction.view();
        const owned = context.with({ object: content.type });
        let isTextChanged = false;
        for (const [id, row] of then) {
            const reference = content.type.reference(context.scope, id);
            for (const field of await context.authorization.editable(content.type, row)) {
                const version = await Chunk.sequence(snapshot, context.scope, reference, field);
                const text = await Chunk.sequence(view, context.scope, reference, field);
                const edits = text.restore(version);
                if (edits.length > 0) {
                    await Chunk.apply(owned, id, field, edits);
                    isTextChanged = true;
                }
            }
        }

        return writes.length > 0 || isTextChanged;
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
