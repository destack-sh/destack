import { type JsonObject, type JsonValue, present, type TimeScale } from "@destack/schema";
import { TimeUnit } from "../field/unit.ts";
import { ObjectNesting } from "../display/nesting.ts";
import type { ObjectType } from "../object/object.ts";
import { type TraitBehavior, callableTrait } from "./trait.ts";

/** When objects start, and when they end: at a time field, or after a duration field. */
export type TimedDefinition =
    | {
          /** The time field the objects start at. */
          readonly start: string;
          /** The time field the objects end at. */
          readonly end: string;
      }
    | {
          /** The time field the objects start at. */
          readonly start: string;
          /** The duration field the objects last for. */
          readonly duration: string;
      };

/** An object with its start and end, in milliseconds. */
export interface TimedEntry {
    /** The object. */
    readonly row: JsonObject;
    /** When it starts. */
    readonly start: number;
    /** When it ends. */
    readonly end: number;
}

/** A shared time axis: the window its objects span and each object on it. */
export interface TimedAxis {
    /** The window from the first start to the last end. */
    readonly window: TimeScale;
    /** The objects with a start and an end, in the order given. */
    readonly entries: readonly TimedEntry[];
}

/** Objects that take place over a stretch of time. */
const timedTrait: TraitBehavior<TimedDefinition> = {
    key: "timed",
    options: (definition) => definition.timed,
    columns: () => ({}),
    constraints: () => [],
    methods: () => ({}),
    validate: (options, object) => {
        Timed.of(object, options);
    },
};

/** Give objects a start and an end, at a time field or after a duration field. */
export const timed = callableTrait("timed", timedTrait);

/** The times of a type's objects: where each starts and ends, in milliseconds. */
export class Timed {
    /** The field the objects start at. */
    readonly start: string;
    /** The unit the start counts in. */
    readonly #startUnit: TimeUnit;
    /** The field the objects end at, or last for. */
    readonly end: { readonly field: string } | { readonly duration: string };
    /** The unit the end or the duration counts in. */
    readonly #endUnit: TimeUnit;

    /** Read a type's times, refusing fields that hold none. */
    static of(type: ObjectType, definition: TimedDefinition): Timed {
        // read the start and the end, each with its unit
        const start = Timed.#instant(type, definition.start);
        if ("end" in definition) {
            return new Timed(
                definition.start,
                start,
                { field: definition.end },
                Timed.#instant(type, definition.end),
            );
        }

        // read the duration's unit
        const field = type.field(definition.duration);
        const unit = present(
            field?.unit,
            `the duration field '${definition.duration}' of ${type.name}`,
        );

        return new Timed(definition.start, start, { duration: definition.duration }, unit);
    }

    /** Keep the fields and units of a type's times. */
    constructor(
        start: string,
        startUnit: TimeUnit,
        end: { readonly field: string } | { readonly duration: string },
        endUnit: TimeUnit,
    ) {
        // keep each field with its unit
        this.start = start;
        this.#startUnit = startUnit;
        this.end = end;
        this.#endUnit = endUnit;
    }

    /** Read an object's start and end in milliseconds, absent for an object without both. */
    period(row: JsonObject): { readonly start: number; readonly end: number } | undefined {
        // read the start, then the end by its field or after the duration
        const start = milliseconds(row[this.start], this.#startUnit);
        const after =
            "field" in this.end
                ? milliseconds(row[this.end.field], this.#endUnit)
                : milliseconds(row[this.end.duration], this.#endUnit);
        if (start === undefined || after === undefined) {
            return undefined;
        }

        return { start, end: "field" in this.end ? after : start + after };
    }

    /** List the fields an object's period takes: its start, then its end or its duration. */
    get inputs(): readonly string[] {
        return [this.start, "field" in this.end ? this.end.field : this.end.duration];
    }

    /** Write the field values placing an object over a period in milliseconds. */
    values(period: TimeScale): JsonObject {
        // write the start, then the end or the length after it
        const start = TimeUnit.count(period.start, this.#startUnit);
        const end =
            "field" in this.end
                ? { [this.end.field]: TimeUnit.count(period.end, this.#endUnit) }
                : { [this.end.duration]: TimeUnit.count(period.end - period.start, this.#endUnit) };

        return { [this.start]: start, ...end };
    }

    /** Place objects with a start and an end on one axis, absent when none has both. */
    axis(rows: readonly JsonObject[]): TimedAxis | undefined {
        // read each object's period
        const entries = rows.flatMap((row) => {
            const period = this.period(row);

            return period === undefined ? [] : [{ row, ...period }];
        });

        // span the periods, at least one millisecond long
        if (entries.length === 0) {
            return undefined;
        }
        const start = Math.min(...entries.map((each) => each.start));
        const end = Math.max(...entries.map((each) => each.end));
        const length = Math.max(1, end - start);

        return { window: { start, end: start + length }, entries };
    }

    /** Read the objects on the critical path: the chain of children that sets each parent's end. */
    critical(nesting: ObjectNesting, rows: readonly JsonObject[]): ReadonlySet<JsonObject> {
        // read each timed object's period under its parent
        const entries = this.axis(rows)?.entries ?? [];
        const roots = new Set(
            ObjectNesting.nest(
                nesting,
                entries.map((each) => each.row),
            )
                .filter((each) => each.isLast.length === 0)
                .map((each) => each.row),
        );
        const children = Map.groupBy(
            entries.filter((each) => !roots.has(each.row)),
            (each) => JSON.stringify(each.row[nesting.parent]),
        );

        // start at the root that ends last
        const critical = new Set<JsonObject>();
        const last = entries
            .filter((each) => roots.has(each.row))
            .toSorted((left, right) => right.end - left.end)[0];
        if (last !== undefined) {
            markCritical(last, nesting, children, critical);
        }

        return critical;
    }

    /** Extend a list query to read the objects starting before a window ends, in start order. */
    query<Query extends { readonly where?: object; readonly orderBy?: object }>(
        query: Query,
        window?: TimeScale,
    ): Query {
        // read the objects starting before the window ends
        const before = window === undefined ? undefined : { [this.start]: { lt: window.end } };
        const where =
            before === undefined
                ? query.where
                : query.where === undefined
                  ? before
                  : { AND: [query.where, before] };

        return {
            ...query,
            ...(where === undefined ? {} : { where }),
            orderBy: { [this.start]: "asc", ...query.orderBy },
        };
    }

    /** Read the unit of a time field, or of an events type's time, refusing another field. */
    static #instant(type: ObjectType, name: string): TimeUnit {
        // count an event's time in microseconds, a time field's in milliseconds
        if (type.storage === "events" && name === "time") {
            return "microsecond";
        } else if (type.field(name)?.type === "time") {
            return "millisecond";
        }

        throw new TypeError(`${type.name} is timed by '${name}', which is no time field`);
    }
}

/** Mark an object critical, then the children on its critical path. */
function markCritical(
    entry: TimedEntry,
    nesting: ObjectNesting,
    children: ReadonlyMap<string, readonly TimedEntry[]>,
    critical: Set<JsonObject>,
): void {
    // mark the object, then each child that ends before the last marked one starts
    critical.add(entry.row);
    const below = (children.get(JSON.stringify(entry.row[nesting.id])) ?? []).toSorted(
        (left, right) => right.end - left.end,
    );
    let cursor = entry.end;
    for (const child of below) {
        if (child.end <= cursor) {
            markCritical(child, nesting, children, critical);
            cursor = child.start;
        }
    }
}

/** Convert a time or duration in a unit to milliseconds, absent for a value that is no number. */
function milliseconds(value: JsonValue | undefined, unit: TimeUnit): number | undefined {
    return typeof value === "number" ? TimeUnit.milliseconds(value, unit) : undefined;
}
