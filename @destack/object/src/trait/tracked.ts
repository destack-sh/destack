import type { Permission } from "@destack/access";
import { Duration, present, schema } from "@destack/schema";
import { TABLE, type Row, Table, LogPosition } from "@destack/db";
import type { Snapshot } from "@destack/db/database";
import type { ActivityTable } from "../history/activity.ts";
import { defineMethod, type Method } from "../method/method.ts";
import type { MethodContext } from "../method/context.ts";
import { Step } from "../method/step.ts";
import type { ObjectOf, ObjectType } from "../object/object.ts";
import type { Procedure, ReplayFields, TargetFields } from "../method/procedure.ts";
import { type TraitPermission, type TraitBehavior, callableTrait } from "./trait.ts";
import { Execution, type StoreExecution } from "../method/execution.ts";
import { t } from "@destack/locale";
import { Transitions } from "./transition.ts";
import { Chunk } from "../text/chunk.ts";
import { TextEdit } from "../sequence/index.ts";

/** The options of history tracking. */
export interface TrackedDefinition<
    Permissions extends string = string,
> extends TraitPermission<Permissions> {
    /** The activity type the history groups changes into, attached by the tracked permission. */
    readonly activity: ObjectOf<{ table: ActivityTable }>;
    /** How long one activity continues after its last change, 10 minutes by default. */
    readonly session?: Duration;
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
      }
    : {};

/** The procedures history derives. */
export type TrackedProcedures<Object extends ObjectType> = {
    revert: Procedure<
        schema.Object<TargetFields<Object> & ReplayFields<Object> & PositionField>,
        typeof Reversion
    >;
};

/** The result of a revert: the edits undoing it in each text field it changed. */
export const Reversion = schema.object({
    /** The edits undoing the revert, in order, by text field. */
    inverse: schema.record(schema.string(), schema.array(TextEdit)),
});
/** The result of a revert: the edits undoing it in each text field it changed. */
export type Reversion = schema.Infer<typeof Reversion>;

/** The input field with the log position an object is read or reverted at. */
type PositionField = { readonly at: typeof LogPosition };

/** Objects recording their history, grouped into activities. */
const trackedTrait: TraitBehavior<TrackedDefinition> = {
    key: "tracked",
    storages: ["durable"],
    options: (definition) => definition.tracked,
    columns: () => ({}),
    constraints: () => [],
    methods: (options) => ({ revert: Tracked.revert(options.by) }),
    validate: (options, object) => {
        // require a valid session
        if (options.session !== undefined) {
            Duration.require(options.session, `history session of ${object.name}`);
        }
    },
};

/** Record objects' history, grouped into activities. */
export const tracked = callableTrait("tracked", trackedTrait);

/** The history of tracked objects: reverting them and reading them as of a position. */
export const Tracked = {
    /** Revert an object's fields and texts to a position. */
    revert(permission: string): Method {
        return defineMethod<{
            kind: "revert";
            permission: string;
            output: typeof Reversion;
            mutates: true;
        }>({
            title: t.context("action")`Revert`,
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
            handler: async (context, execution) => {
                // write back the changed fields the history records, sensitive ones being unlogged
                const snapshot = execution.transaction.database.log.at(
                    LogPosition.parse(context.input["at"]),
                );
                const row = await Tracked.earlier(
                    context,
                    Execution.store(execution, context),
                    present(
                        context.object.reading,
                        `the read permission of ${context.object.name}`,
                    ),
                    snapshot,
                );
                const target: Row = context.target;
                const encoded = context.object.table[TABLE].encode(row);
                const current = context.object.table[TABLE].encode(target);
                const changes = Object.fromEntries(
                    context.object.written.flatMap((name) => {
                        const value = row[name];

                        return value === undefined || Step.same(encoded[name], current[name])
                            ? []
                            : [[name, value] as const];
                    }),
                );

                // return each text field to the position, as edits that merge with others'
                const reference = context.reference();
                const view = execution.transaction.view();
                const inverse: Record<string, TextEdit[]> = {};
                for (const field of context.object.text) {
                    const version = await Chunk.sequence(snapshot, context.scope, reference, field);
                    const text = await Chunk.sequence(view, context.scope, reference, field);
                    const edits = text.restore(version);
                    if (edits.length > 0) {
                        inverse[field] = await Chunk.apply(
                            context,
                            execution,
                            context.id,
                            field,
                            edits,
                        );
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

                return { inverse };
            },
            inverse: (step) => {
                // restore reverted fields unchanged since, each state only along a transition back
                const current = step.current;
                if (current === undefined || step.result === undefined) {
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

    /** Read the call's object in a snapshot, readable by the caller then and now. */
    earlier(
        context: MethodContext<{ readonly table: Table }, unknown>,
        execution: StoreExecution,
        permission: Permission,
        snapshot: Snapshot,
    ): Promise<Row> {
        return execution.authorization.readIn(context, context.id, snapshot, execution, permission);
    },
};
