import { Condition, type OpenCondition, type Rollup, type RollupEnd, TABLE } from "@destack/db";
import { JsonValue, present, schema } from "@destack/schema";
import type { MethodCall } from "../method/call.ts";
import { ObjectError } from "../error/error.ts";
import { FieldRevision, REVISION_KINDS } from "./line.ts";

/** The parts of a revision a series replays. */
const SESSION = schema.object({
    /** What the session did to the object. */
    kind: schema.enum(REVISION_KINDS),
    /** When its latest change committed, in UTC epoch milliseconds. */
    endedAt: schema.number(),
    /** The edition of the object's fields its values are in. */
    edition: schema.number().int(),
    /** Each field the session changed, with its value before and after. */
    fields: schema.record(schema.string(), FieldRevision),
    /** The text fields the session edited. */
    texts: schema.array(schema.string()),
});

/** The narrowest step, a minute: the finest resolution a chart of a day reads. */
export const MIN_STEP_MILLISECONDS = 60_000;

/** The folded series, each group's steps oldest first. */
export const SeriesResult = schema.object({
    /** The series, one per group of key values. */
    series: schema.array(
        schema.object({
            /** The value of each grouping key. */
            group: schema.record(
                schema.string(),
                schema.union([schema.string(), schema.number()]).nullable(),
            ),
            /** The steps with events. */
            steps: schema.array(
                schema.object({
                    /** The step's start: Unix microseconds for events, milliseconds for records. */
                    start: schema.number(),
                    /** The folded value. */
                    value: schema.number(),
                    /** The events or objects folded. */
                    events: schema.number().int(),
                }),
            ),
        }),
    ),
});

/** The longest record series, in steps: a year of days reads as one chart. */
const MAX_RECORD_STEPS = 366;

/** A fold of one record's rollup over its related objects' history, per step. */
export const RecordSeriesQuery = schema.object({
    /** The rollup field folded. */
    measure: schema.string().min(1),
    /** The step width in milliseconds. */
    step: schema.number().int().min(MIN_STEP_MILLISECONDS),
    /** The earliest time, in UTC epoch milliseconds. */
    from: schema.number().int(),
    /** The time the steps come before, in UTC epoch milliseconds. */
    before: schema.number().int(),
});

/**
 * The folding of a record's rollup over its related objects' history.
 *
 * Purged objects count nowhere, as purging erases them.
 */
export const RecordSeries = {
    /** Replay a rollup's related objects back through their revisions to each step's end. */
    async replay(context: MethodCall): Promise<schema.Infer<typeof SeriesResult>> {
        // read the rollup and the steps, none after now
        const { measure, step, from, before } = RecordSeriesQuery.parse(context.input);
        const expression = context.object.field(measure)?.expression;
        if (expression?.kind !== "rollup") {
            throw ObjectError.of(
                "READ_INVALID",
                `measure '${measure}' is invalid: not a rollup of ${context.object.name}`,
            );
        } else if (expression.function === "first" || expression.function === "last") {
            throw ObjectError.of(
                "READ_INVALID",
                `measure '${measure}' is invalid: rollup '${expression.function}' has no series`,
            );
        }
        const folded = expression.function;
        const end = Math.min(before, context.now);
        const starts = Array.from(
            { length: Math.max(0, Math.ceil((end - from) / step)) },
            (_, index) => from + index * step,
        );
        if (starts.length > MAX_RECORD_STEPS) {
            throw ObjectError.of(
                "READ_INVALID",
                `series of '${measure}' is invalid: has ${starts.length} steps, at most ${MAX_RECORD_STEPS}`,
            );
        }

        // follow the rollup's relation to tracked objects keyed to this one
        const { relations } = context.execution.store;
        const { object: related, relation } = relations.related(context.object, expression.via);
        const on = relation.on;
        if (on.kind !== "key" || related.declared.tracked === undefined) {
            throw new TypeError(
                `rollup '${measure}' of '${context.object.name}' needs tracked objects related by a key`,
            );
        }
        const { object: revision } = relations.related(related, "revisions");

        // read the revisions of the related type since the first step, newest first
        const read = await context.transaction.read(revision.table).findMany({
            where: {
                scope: context.scope,
                parent: { packageId: related.package.id, type: related.name },
                endedAt: { gt: from },
            },
            orderBy: { endedAt: "desc" },
        });

        // decode each revision once: its object, kind, time, edition and changes
        const sessions = read.map((row) => {
            // read the object it belongs to from its parent
            const record = revision.table[TABLE].encodeRecord(row);
            const parent = record["parent"] ?? null;
            const of = JsonValue.isObject(parent) ? parent["id"] : undefined;

            return {
                of: schema.string().parse(of),
                ...SESSION.parse({
                    kind: record["kind"],
                    endedAt: record["endedAt"],
                    edition: record["edition"],
                    fields: record["fields"],
                    texts: record["texts"],
                }),
            };
        });

        // read the objects related now and those the revisions changed, in every phase
        const id: string = present(context.id, "the series' object");
        const definition = related.table[TABLE];
        const [key = on.column] = definition.names([on.column]);
        const keyed = key === on.column ? { [key]: id } : { [key]: { id } };
        const owned = Map.groupBy(sessions, (session) => session.of);
        const changed = [...owned.keys()];
        const candidates = await context.transaction.read(related.table).findMany({
            where: {
                scope: context.scope,
                OR: [keyed, { id: { in: changed } }],
            },
        });

        // filter by the list's permission
        const { listing } = related;
        const rows =
            listing === undefined ? [] : await context.filter(related, listing, candidates);

        // decide which states the rollup measures: related, in its condition and the relation's phases
        const conditions: OpenCondition[] = [
            keyed,
            expression.where,
            ...(relation.where === undefined ? [] : [relation.where]),
        ];
        const matches = Condition.matcher({ AND: conditions }, related.table, refuseVariable);

        // replay each object back through its revisions, the latest step first
        const values: number[][] = starts.map(() => []);
        for (const row of rows) {
            const own = owned.get(schema.string().parse(row["id"])) ?? [];
            let state: Record<string, JsonValue> | undefined = definition.encodeRecord(row);
            let next = 0;
            for (let index = starts.length - 1; index >= 0; index--) {
                // undo the sessions ending after the step's end, a creation removing the object
                const time = Math.min(present(starts[index], "the step") + step, end);
                while (next < own.length && present(own[next], "the session").endedAt > time) {
                    const session = present(own[next], "the session");
                    const revised = related.upgradeRevision(session);
                    state =
                        session.kind === "create" || state === undefined
                            ? undefined
                            : {
                                  ...state,
                                  ...Object.fromEntries(
                                      Object.entries(revised.fields).map(([name, value]) => [
                                          name,
                                          value.before,
                                      ]),
                                  ),
                              };
                    next++;
                }

                // measure the state when the rollup does
                if (state !== undefined && matches(state)) {
                    const value = expression.column === undefined ? 1 : state[expression.column];
                    if (typeof value === "number") {
                        values[index]?.push(value);
                    }
                }
            }
        }

        // fold each step's values as the rollup does, skipping an absent measure
        const steps = starts.flatMap((start, index) => {
            const measured = values[index] ?? [];
            const value = fold(folded, measured);

            return value === undefined ? [] : [{ start, value, events: measured.length }];
        });

        return { series: [{ group: { id }, steps }] };
    },
};

/** Fold measured values as a rollup does: a count is zero without values, the others absent. */
function fold(measure: Exclude<Rollup, RollupEnd>, values: readonly number[]): number | undefined {
    // count every value, even none
    if (measure === "count") {
        return values.length;
    }
    // measure none as absent
    else if (values.length === 0) {
        return undefined;
    }
    // add up, average, or take the least or greatest
    else if (measure === "sum") {
        return values.reduce((total, value) => total + value, 0);
    } else if (measure === "avg") {
        return values.reduce((total, value) => total + value, 0) / values.length;
    } else if (measure === "min") {
        return Math.min(...values);
    } else {
        return Math.max(...values);
    }
}

/** Refuse a variable in a rollup's condition, which a series reads at no one time. */
function refuseVariable(variable: string): never {
    throw ObjectError.of(
        "READ_INVALID",
        `variable '${variable}' is invalid: a series reads a rollup's condition at no one time`,
    );
}
