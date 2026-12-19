import {
    type JsonObject,
    type JsonValue,
    PlainDate,
    present,
    type TimeScale,
    TimeZone,
} from "@destack/schema";
import type { Moment } from "@destack/db";
import { TimeUnit } from "../field/unit.ts";
import { ObjectNesting } from "../display/nesting.ts";
import type { ObjectType } from "../object/object.ts";
import { type TraitBehavior, callableTrait } from "./trait.ts";

/** The clock a timed field counts in: a unit of time, or whole days in the reader's time zone. */
type TimedClock = TimeUnit | "day";

/** When objects start, and when they end: at a time or date field, or after a duration field. */
export type TimedDefinition =
    | {
          /** The time or date field the objects start at. */
          readonly start: string;
          /** The time or date field the objects end at, an open end running to now. */
          readonly end: string;
      }
    | {
          /** The time or date field the objects start at. */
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
    /** The clock the start counts in. */
    readonly #startClock: TimedClock;
    /** The field the objects end at, or last for. */
    readonly end: { readonly field: string } | { readonly duration: string };
    /** The clock the end or the duration counts in. */
    readonly #endClock: TimedClock;

    /** Read a type's times, refusing fields that hold none. */
    static of(type: ObjectType, definition: TimedDefinition): Timed {
        // read the start and the end, each with its clock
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
        startClock: TimedClock,
        end: { readonly field: string } | { readonly duration: string },
        endClock: TimedClock,
    ) {
        // keep each field with its clock
        this.start = start;
        this.#startClock = startClock;
        this.end = end;
        this.#endClock = endClock;
    }

    /** Read an object's start and end in milliseconds, absent for an object without a start. */
    period(
        row: JsonObject,
        moment: Moment,
    ): { readonly start: number; readonly end: number } | undefined {
        // read the start
        const start = instantOf(row[this.start], this.#startClock, moment.timeZone);
        if (start === undefined) {
            return undefined;
        }

        // end after the duration
        if (!("field" in this.end)) {
            const length = instantOf(row[this.end.duration], this.#endClock, moment.timeZone);

            return length === undefined ? undefined : { start, end: start + length };
        }
        // end at the end field, through the last day of a date
        const end = row[this.end.field];
        if (end !== null && end !== undefined) {
            const at = present(
                instantOf(end, this.#endClock, moment.timeZone, true),
                `the end of ${this.end.field}`,
            );

            return { start, end: Math.max(start, at) };
        }
        // run an open end to now, at least through a start day
        const first =
            this.#startClock === "day"
                ? present(instantOf(row[this.start], "day", moment.timeZone, true), "the start day")
                : start;

        return { start, end: Math.max(moment.now, first) };
    }

    /** Write the values that start an object at a time, as long as before and open if it was. */
    move(row: JsonObject, at: number, moment: Moment): JsonObject {
        // keep an object without a start where it is
        const period = this.period(row, moment);
        if (period === undefined) {
            return {};
        }

        // keep an open end open, else end as long after as before
        const isOpen = "field" in this.end && row[this.end.field] == null;
        const moved = this.values({ start: at, end: at + period.end - period.start }, moment);

        return isOpen && "field" in this.end ? { ...moved, [this.end.field]: null } : moved;
    }

    /** List the fields an object's period takes: its start, then its end or its duration. */
    get inputs(): readonly string[] {
        return [this.start, "field" in this.end ? this.end.field : this.end.duration];
    }

    /** Write the field values placing an object over a period in milliseconds. */
    values(period: TimeScale, moment: Moment): JsonObject {
        // write the start, then the end through its last day, or the length after the start
        const start = valueOf(period.start, this.#startClock, moment.timeZone, false);
        const end =
            "field" in this.end
                ? { [this.end.field]: valueOf(period.end, this.#endClock, moment.timeZone, true) }
                : {
                      [this.end.duration]: valueOf(
                          period.end - period.start,
                          this.#endClock,
                          moment.timeZone,
                          false,
                      ),
                  };

        return { [this.start]: start, ...end };
    }

    /** Place objects with a start on one axis, absent when none has one. */
    axis(rows: readonly JsonObject[], moment: Moment): TimedAxis | undefined {
        // read each object's period
        const entries = rows.flatMap((row) => {
            const period = this.period(row, moment);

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
    critical(
        nesting: ObjectNesting,
        rows: readonly JsonObject[],
        moment: Moment,
    ): ReadonlySet<JsonObject> {
        // read each timed object's period under its parent
        const entries = this.axis(rows, moment)?.entries ?? [];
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
        zone: TimeZone,
        window?: TimeScale,
    ): Query {
        // read the objects starting before the window ends, by its last day for a date
        const end =
            window === undefined ? undefined : valueOf(window.end, this.#startClock, zone, true);
        const before =
            end === undefined
                ? undefined
                : { [this.start]: this.#startClock === "day" ? { lte: end } : { lt: end } };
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

    /** Read the clock of a time or date field, or of an events type's time, refusing another. */
    static #instant(type: ObjectType, name: string): TimedClock {
        // count an event's time in microseconds, a time field's in milliseconds, a date's in days
        const kind = type.field(name)?.type;
        if (type.storage === "events" && name === "time") {
            return "microsecond";
        } else if (kind === "time") {
            return "millisecond";
        } else if (kind === "date") {
            return "day";
        }

        throw new TypeError(`${type.name} is timed by '${name}', which is no time or date field`);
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

/** Read a stored value as milliseconds: a count of a unit, or a day's start, or its end. */
function instantOf(
    value: JsonValue | undefined,
    clock: TimedClock,
    zone: TimeZone,
    isEnd = false,
): number | undefined {
    // read a day's first or last instant in the zone
    if (clock === "day") {
        const parsed = PlainDate.safeParse(value);
        if (!parsed.success) {
            return undefined;
        }
        const day = isEnd ? PlainDate.add(parsed.data, { days: 1 }) : parsed.data;

        return TimeZone.instant(zone, day, "00:00");
    }

    return typeof value === "number" ? TimeUnit.milliseconds(value, clock) : undefined;
}

/** Write milliseconds as a stored value: a count of a unit, or the day it starts or ends on. */
function valueOf(at: number, clock: TimedClock, zone: TimeZone, isEnd: boolean): JsonValue {
    return clock === "day" ? TimeZone.date(zone, isEnd ? at - 1 : at) : TimeUnit.count(at, clock);
}
