import { argument, type Localization, t } from "@destack/locale";
import { ObjectReference } from "@destack/sync";
import {
    Instant,
    type JsonObject,
    type JsonValue,
    PlainDate,
    type PlainTime,
    present,
    Repeat,
    schema,
    type TimeScale,
    TimeZone,
} from "@destack/schema";
import { type JsonCondition, type Moment, Row, Table } from "@destack/db";
import { refuseInput } from "../error/error.ts";
import { type Field, field } from "../field/field.ts";
import { TimeUnit } from "../field/unit.ts";
import { ObjectNesting } from "../display/nesting.ts";
import { method } from "../method/builder.ts";
import type { InputOf } from "../method/input.ts";
import type { Method } from "../method/method.ts";
import type { ValueType } from "../presentation/value.ts";
import type { ObjectType } from "../object/object.ts";
import {
    callableTrait,
    type TraitBehavior,
    type TraitPermission,
    type TraitPermissionOf,
} from "./trait.ts";

/** The hour a whole day starts at once it takes a time, the first of a usual working day. */
export const DAY_START = "09:00";

/** The length of a new object, and of a whole day once it takes a time: an hour in milliseconds. */
const DAY_LENGTH = 60 * 60 * 1000;

/** The step a new object starts on, in milliseconds: half its length. */
const NEW_STEP = DAY_LENGTH / 2;

/** The clock a timed field counts in: a unit of time, or whole days in the reader's time zone. */
type TimedClock = TimeUnit | "day";

/** The fields of a period: a start, and an end or a duration, else a day or a moment. */
export interface TimedFields {
    /** The time or date field the objects start at. */
    readonly start: string;
    /** The time or date field the objects end at, an open end running to now. */
    readonly end?: string;
    /** The duration field the objects last for. */
    readonly duration?: string;
    /** The field with the time zone the objects repeat in, the reader's when absent. */
    readonly zone?: string;
    /** The field with the time zone the end reads in, the start's where absent. */
    readonly endZone?: string;
}

/** When objects take place: by their own fields, or by those of each kind of a variant. */
export type TimedDefinition = (
    | TimedFields
    | {
          /** The variant field with the period. */
          readonly in: string;
          /** The members of each kind with its period. */
          readonly kinds: Readonly<Record<string, TimedFields>>;
      }
) & {
    /** The field with the repeat of the objects. */
    readonly repeat?: string;
    /** The struct field with the series and the date an object replaces, as `series` and `date`. */
    readonly replaces?: string;
    /** The permission whose holders split a repeating object. */
    readonly by?: string;
};

/** The input of splitting a repeating object at one of its dates. */
const SPLIT_INPUT = {
    /** The date of the repeat. */
    date: field.date().labeled(t.context("label")`date`),
    /** Whether the repeat leaves its series alone or with the later ones. */
    take: field
        .enum({
            one: { title: t.context("option")`This one` },
            following: { title: t.context("option")`This and following` },
        })
        .labeled(t.context("label")`change`),
    /** Where the repeat moves, its own time by default: instants, or its first and last day. */
    period: field
        .json(
            schema.union([
                schema.object({ start: Instant, end: Instant }),
                schema.object({ start: PlainDate, end: PlainDate }),
            ]),
        )
        .optional()
        .labeled(t.context("label")`time`, "clock"),
};

/** How a repeating object splits. */
export type TimedSplit = schema.Infer<InputOf<typeof SPLIT_INPUT>>;

/** The method a repeating object takes, none without a permission for it. */
export type TimedMethodMap<Definition> = {
    readonly [Name in "split" as Definition extends TraitPermission ? Name : never]: Method<{
        kind: "custom";
        permission: NonNullable<TraitPermissionOf<Definition>>;
        input: InputOf<typeof SPLIT_INPUT>;
        output: typeof ObjectReference;
        mutates: true;
    }>;
};

/** One time an object takes place: once, or as one of its repeats. */
export interface TimedOccurrence {
    /** The date it starts on in its own time zone, which tells its repeats apart. */
    readonly date: PlainDate;
    /** When it starts, in milliseconds. */
    readonly start: number;
    /** When it ends, in milliseconds. */
    readonly end: number;
    /** Whether it takes whole days. */
    readonly isWholeDay: boolean;
}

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
    methods: ({ by }) => (by === undefined ? {} : { split: splitMethod(by) }),
    validate: (options, object) => {
        // split only objects that repeat and say what they replace
        const timed = Timed.of(object, options);
        if (
            options.by !== undefined &&
            (timed.repeat === undefined || timed.replaces === undefined)
        ) {
            throw new TypeError(`${object.name} splits without a repeat and what it replaces`);
        }
    },
};

/** Give objects a start and an end, at a time field or after a duration field. */
export const timed = callableTrait("timed", timedTrait);

/** Declare splitting a repeating object: the repeat becomes an object of its own. */
function splitMethod<const Permission extends string>(permission: Permission) {
    return method
        .mutation({
            title: t.context("action")`Change repeat`,
            success: t`Repeat of ${argument("objects")} changed`,
            failure: t`Could not change the repeat of ${argument("objects")}`,
            icon: "repeat",
            permission,
            isPredicted: false,
            input: SPLIT_INPUT,
            output: ObjectReference,
        })
        .replace(async (call) => {
            // read what ends or skips in the series, and the values of the new object
            const target = present(call.target, "the object to split");
            const times = present(call.object.timed, `the times of ${call.object.name}`);
            const { series, object } = times.split(
                Table.json(call.object.table, Row.parse(target)),
                call.input,
            );

            // write the series, then copy it with what it contains as the installation
            await call.update(series);
            const id = await call.deriveId(call.object.identity);
            await call.copy(call.object, target, object, id, await call.as(call.self));

            return call.object.reference(call.scope, id);
        });
}

/** A day in milliseconds, from which on a period has a last day of its own. */
const DAY = 86_400_000;

/** The period one set of fields gives: its start and its end, each with its clock. */
class TimedSpan {
    /** The kind of the variant the fields belong to, absent for the object's own. */
    readonly kind: string | undefined;
    /** The names of the fields. */
    readonly fields: TimedFields;
    /** The clock the start counts in. */
    readonly startClock: TimedClock;
    /** The clock the end or the duration counts in. */
    readonly #endClock: TimedClock;

    /** Read the clocks of the fields, refusing fields without times. */
    constructor(
        kind: string | undefined,
        fields: TimedFields,
        type: ObjectType,
        read: (name: string) => Field | undefined,
    ) {
        // read the start's clock, and the end's or the duration's
        this.kind = kind;
        this.fields = fields;
        this.startClock = clockOf(type, fields.start, read(fields.start));
        this.#endClock =
            fields.duration !== undefined
                ? present(
                      read(fields.duration)?.unit,
                      `the duration field '${fields.duration}' of ${type.name}`,
                  )
                : fields.end === undefined
                  ? this.startClock
                  : clockOf(type, fields.end, read(fields.end));
    }

    /** Whether the period starts and ends on whole days. */
    get isDaily(): boolean {
        return this.startClock === "day" && this.#endClock === "day";
    }

    /** List the fields a period takes: its start, then its end or its duration. */
    get inputs(): readonly string[] {
        const { start, end, duration } = this.fields;

        return [start, end, duration].filter((name) => name !== undefined);
    }

    /** Read the start and end in milliseconds, absent without a start. */
    period(value: JsonObject, moment: Moment): TimeScale | undefined {
        // read the start, and the end of a start day
        const { timeZone } = moment;
        const { end, duration } = this.fields;
        const start = instantOf(value[this.fields.start], this.startClock, timeZone);
        if (start === undefined) {
            return undefined;
        }
        const first =
            this.startClock === "day"
                ? present(
                      instantOf(value[this.fields.start], "day", timeZone, true),
                      "the start day",
                  )
                : start;

        // end after the duration
        if (duration !== undefined) {
            const length = instantOf(value[duration], this.#endClock, timeZone);

            return length === undefined ? undefined : { start, end: start + length };
        }
        // take the day or the moment without an end
        else if (end === undefined) {
            return { start, end: first };
        }
        // run an open end to now, at least through a start day
        else if (value[end] === null || value[end] === undefined) {
            return { start, end: Math.max(moment.now, first) };
        }

        // end at the end field, through the last day of a date
        const at = present(
            instantOf(value[end], this.#endClock, timeZone, true),
            `the end of ${end}`,
        );

        return { start, end: Math.max(start, at) };
    }

    /** Write a time zone to the fields with one. */
    zones(timeZone: TimeZone): JsonObject {
        const { zone, endZone } = this.fields;

        return Object.fromEntries(
            [zone, endZone].flatMap((name) => (name === undefined ? [] : [[name, timeZone]])),
        );
    }

    /** Write the field values of a period in milliseconds. */
    values(period: TimeScale, timeZone: TimeZone): JsonObject {
        // write the start, then the end through its last day, or the length after the start
        const { start, end, duration } = this.fields;
        const length = period.end - period.start;

        return {
            [start]: valueOf(period.start, this.startClock, timeZone, false),
            ...(end === undefined
                ? {}
                : { [end]: valueOf(period.end, this.#endClock, timeZone, true) }),
            ...(duration === undefined
                ? {}
                : { [duration]: valueOf(length, this.#endClock, timeZone, false) }),
        };
    }

    /** Write the values of a value's period elsewhere, an open end staying open. */
    moved(value: JsonObject, period: TimeScale, timeZone: TimeZone): JsonObject {
        const { end } = this.fields;
        const isOpen = end !== undefined && (value[end] ?? null) === null;

        return { ...this.values(period, timeZone), ...(isOpen ? { [end]: null } : {}) };
    }

    /** Write the condition of the periods starting before a time. */
    before(at: number, timeZone: TimeZone, on: TimedComparison): JsonCondition {
        // compare a date with the last day before the time
        const last = valueOf(at, this.startClock, timeZone, true);

        return on(this.fields.start, this.startClock === "day" ? { lte: last } : { lt: last });
    }

    /** Write the condition of the periods meeting a window. */
    within(window: TimeScale, timeZone: TimeZone, on: TimedComparison): JsonCondition {
        // read every earlier period of a duration, whose end no field stores
        const { start, end, duration } = this.fields;
        const before = this.before(window.end, timeZone, on);
        if (duration !== undefined) {
            return before;
        }

        // start in the window, or end in or after it, an open end among them
        const from = valueOf(window.start, this.startClock, timeZone, false);
        const until = valueOf(window.start, this.#endClock, timeZone, false);
        const starts = on(start, { gte: from });
        const ends =
            end === undefined
                ? []
                : [
                      on(end, this.#endClock === "day" ? { gte: until } : { gt: until }),
                      on(end, { isNull: true }),
                  ];

        return { AND: [before, ends.length === 0 ? starts : { OR: [starts, ...ends] }] };
    }
}

/** Write a comparison of a field of a period as a condition on the object. */
type TimedComparison = (name: string, comparison: JsonCondition) => JsonCondition;

/** The times of a type's objects: where each starts and ends, in milliseconds. */
export class Timed {
    /** The variant field with the period, absent when the object's own fields give it. */
    readonly field: string | undefined;
    /** The field with the repeat of the objects. */
    readonly repeat: string | undefined;
    /** The field with the series and the date an object replaces. */
    readonly replaces: string | undefined;
    /** The periods the fields give, one for each kind of a variant. */
    readonly #spans: readonly TimedSpan[];

    /** Read a type's times, refusing fields that hold none. */
    static of(type: ObjectType, definition: TimedDefinition): Timed {
        // read the object's own fields
        if (!("in" in definition)) {
            const span = new TimedSpan(undefined, definition, type, (name) => type.field(name));

            return new Timed(undefined, [span], definition);
        }

        // read the members of each kind of the variant
        const source = type.field(definition.in)?.source;
        if (source?.builder !== "variant") {
            throw new TypeError(`${type.name} is timed in '${definition.in}', which is no variant`);
        }
        const [kinds] = source.arguments;
        const spans = Object.entries(definition.kinds).map(([kind, fields]) => {
            const { members } = present(kinds[kind], `the kind '${kind}' of '${definition.in}'`);

            return new TimedSpan(kind, fields, type, (name) => members[name]);
        });

        return new Timed(definition.in, spans, definition);
    }

    /** Keep the periods of a type's times. */
    constructor(
        variant: string | undefined,
        spans: readonly TimedSpan[],
        definition: TimedDefinition,
    ) {
        // refuse times that repeat at another hour for each reader
        const isZoned = spans.every(
            ({ startClock, fields }) => startClock === "day" || fields.zone !== undefined,
        );
        if (definition.repeat !== undefined && !isZoned) {
            throw new TypeError(`'${definition.repeat}' repeats times without a time zone field`);
        }

        // keep the periods, the repeat and what an object replaces
        this.field = variant;
        this.#spans = spans;
        this.repeat = definition.repeat;
        this.replaces = definition.replaces;
    }

    /** Whether every object starts and ends on whole days. */
    get isDaily(): boolean {
        return this.#spans.every((span) => span.isDaily);
    }

    /** The property a calendar places the objects by: the variant, else the start. */
    get property(): string {
        return this.field ?? this.#first.fields.start;
    }

    /** List the fields an object's period takes: the variant, else its start and its end. */
    get inputs(): readonly string[] {
        return this.field === undefined ? this.#first.inputs : [this.field];
    }

    /** Read an object's start and end in milliseconds, absent for an object without a start. */
    period(row: JsonObject, moment: Moment): TimeScale | undefined {
        const read = this.#read(row);

        return read?.span.period(read.value, moment);
    }

    /** Report whether an object takes whole days. */
    isWholeDay(row: JsonObject): boolean {
        return this.#read(row)?.span.startClock === "day";
    }

    /** List the times an object takes place within a window, in order. */
    occurrences(row: JsonObject, window: TimeScale, moment: Moment): TimedOccurrence[] {
        // read the first time, in the object's own time zone
        const read = this.#read(row);
        const period = read?.span.period(read.value, moment);
        if (read === undefined || period === undefined) {
            return [];
        }
        const isWholeDay = read.span.startClock === "day";
        const zone = this.zone(row, moment.timeZone);
        const first = TimeZone.date(zone, period.start);

        // take an object without a repeat once
        const repeat = this.repeats(row);
        if (repeat === undefined) {
            return [{ date: first, ...period, isWholeDay }].filter((each) => meets(each, window));
        }

        // read the wall times of the first
        const last = TimeZone.date(zone, period.end);
        const startTime = TimeZone.time(zone, period.start);
        const endTime = TimeZone.time(zone, period.end);
        const startRest = period.start - TimeZone.instant(zone, first, startTime);
        const endRest = period.end - TimeZone.instant(zone, last, endTime);

        // place each repeat near the window at the same wall times
        const days = PlainDate.daysUntil(first, last);
        const from = PlainDate.add(TimeZone.date(zone, window.start), { days: -days - 1 });
        const to = TimeZone.date(zone, window.end);

        return Repeat.dates(repeat, first, from, to)
            .map((date) => {
                const start = TimeZone.instant(zone, date, startTime) + startRest;
                const end =
                    TimeZone.instant(zone, PlainDate.add(date, { days }), endTime) + endRest;

                return { date, start, end: Math.max(start, end), isWholeDay };
            })
            .filter((each) => meets(each, window));
    }

    /** Read the date an object starts on in its own time zone, absent without a start. */
    start(row: JsonObject, moment: Moment): PlainDate | undefined {
        const period = this.period(row, moment);

        return period === undefined
            ? undefined
            : TimeZone.date(this.zone(row, moment.timeZone), period.start);
    }

    /** Read when an object takes place on one of its dates, absent when it does not. */
    on(row: JsonObject, date: PlainDate, moment: Moment): TimedOccurrence | undefined {
        // find the time that starts on the date in the object's own time zone
        const zone = this.zone(row, moment.timeZone);
        const next = PlainDate.add(date, { days: 1 });
        const window = {
            start: TimeZone.instant(zone, date, "00:00"),
            end: TimeZone.instant(zone, next, "00:00"),
        };

        return this.occurrences(row, window, moment).find((each) => each.date === date);
    }

    /** Write when an object takes place on one of its dates, absent when it does not. */
    text(
        row: JsonObject,
        date: PlainDate,
        locale: Localization,
        moment: Moment,
    ): string | undefined {
        // read its time on the date
        const zone = this.zone(row, moment.timeZone);
        const found = this.on(row, date, moment);
        const day = { weekday: "short", day: "numeric", month: "short" } as const;
        if (found === undefined) {
            return undefined;
        }

        // write whole days as dates, the last one the day before the end
        if (found.isWholeDay) {
            const last = PlainDate.add(TimeZone.date(zone, found.end), { days: -1 });

            return locale.plainDateRange(date, last, day);
        }
        // write a time with its day
        else {
            const time = { ...day, hour: "numeric", minute: "2-digit" } as const;

            return found.end === found.start
                ? locale.date(found.start, time)
                : locale.dateRange(found.start, found.end, time);
        }
    }

    /** Write when an object first takes place, absent for one without a start. */
    first(row: JsonObject, locale: Localization, moment: Moment): string | undefined {
        const date = this.start(row, moment);

        return date === undefined ? undefined : this.text(row, date, locale, moment);
    }

    /** Write a field's period as text, absent for other fields. */
    title(
        name: string,
        value: JsonValue,
        locale: Localization,
        moment: Moment,
    ): string | undefined {
        return name === this.field ? this.first({ [name]: value }, locale, moment) : undefined;
    }

    /** Read when an object repeats, absent for one that happens once. */
    repeats(row: JsonObject): Repeat | undefined {
        const repeat = this.repeat === undefined ? undefined : row[this.repeat];

        return repeat === undefined || repeat === null ? undefined : Repeat.parse(repeat);
    }

    /** Read the time zone an object repeats in, the reader's by default. */
    zone(row: JsonObject, timeZone: TimeZone): TimeZone {
        const read = this.#read(row);
        const zone = read?.span.fields.zone;

        return read === undefined || zone === undefined
            ? timeZone
            : TimeZone.parse(read.value[zone]);
    }

    /** Read the time zone an object ends in, the one it starts in by default. */
    endZone(row: JsonObject, timeZone: TimeZone): TimeZone {
        const read = this.#read(row);
        const zone = read?.span.fields.endZone;

        return read === undefined || zone === undefined
            ? this.zone(row, timeZone)
            : TimeZone.parse(read.value[zone]);
    }

    /** Whether an object stores the time zone it starts in. */
    hasZone(row: JsonObject): boolean {
        return this.#read(row)?.span.fields.zone !== undefined;
    }

    /** Whether an object may end in another time zone than it starts in. */
    hasEndZone(row: JsonObject): boolean {
        return this.#read(row)?.span.fields.endZone !== undefined;
    }

    /** Find the kind of whole days, or of times, absent where objects take only the other. */
    kind(isWholeDay: boolean): string | undefined {
        return this.#spans.find(({ startClock }) => (startClock === "day") === isWholeDay)?.kind;
    }

    /** Whether periods give all a variant takes: each member of its kinds, in days or times. */
    isWhole(kinds: Extract<ValueType, { readonly kind: "variant" }>["kinds"]): boolean {
        // take at most one kind of whole days and one of times
        const days = this.#spans.filter(({ startClock }) => startClock === "day").length;
        const isDistinct = days <= 1 && this.#spans.length - days <= 1;

        // find each member in the period of its kind, required
        return (
            isDistinct &&
            kinds.every(({ value, members }) => {
                const span = this.#spans.find(({ kind }) => kind === value);
                const names: readonly unknown[] = Object.values(span?.fields ?? {});

                return (
                    span !== undefined &&
                    members.every(
                        (each) => each.presence === "required" && names.includes(each.name),
                    )
                );
            })
        );
    }

    /** Write the values that split an object at a repeat: its series', and the new object's. */
    split(
        row: JsonObject,
        { date, take, period: given }: TimedSplit,
    ): { readonly series: JsonObject; readonly object: JsonObject } {
        // read the series, its whole days alike in every time zone
        const { repeat: name, replaces } = this;
        const repeat = this.repeats(row);
        const moment = { now: 0, timeZone: "UTC" };
        const first = this.period(row, moment);
        if (name === undefined || replaces === undefined || repeat === undefined || !first) {
            throw refuseInput({ date }, [
                { path: ["date"], message: "a date of a repeating object" },
            ]);
        }
        const zone = this.zone(row, moment.timeZone);
        const since = TimeZone.date(zone, first.start);

        // refuse a date the object does not happen on, and a period of the other kind
        const isWholeDay = this.isWholeDay(row);
        const occurrence = this.on(row, date, moment);
        const period = given ?? undefined;
        if (occurrence === undefined) {
            throw refuseInput({ date }, [
                { path: ["date"], message: "a date the object repeats on" },
            ]);
        } else if (period !== undefined && isWholeDay !== (typeof period.start === "string")) {
            throw refuseInput({ period }, [
                { path: ["period"], message: isWholeDay ? "whole days" : "instants" },
            ]);
        } else if (period !== undefined && period.end < period.start) {
            throw refuseInput({ period }, [
                { path: ["period"], message: "an end at or after the start" },
            ]);
        }

        // place the new object, where the repeat stands by default
        const { start, end } = period ?? occurrence;
        const placed = this.values(
            row,
            typeof start === "string" || typeof end === "string"
                ? {
                      start: TimeZone.instant("UTC", PlainDate.parse(start), "00:00"),
                      end: TimeZone.instant(
                          "UTC",
                          PlainDate.add(PlainDate.parse(end), { days: 1 }),
                          "00:00",
                      ),
                  }
                : { start, end },
            moment,
        );

        // leave the date out of the series, which the new object replaces
        if (take === "one") {
            return {
                series: { [name]: Repeat.skip(repeat, date) },
                object: {
                    ...placed,
                    [name]: null,
                    [replaces]: { series: { id: schema.string().parse(row["id"]) }, date },
                },
            };
        }

        // refuse the first date, whose following ones are the whole series
        if (date === since) {
            throw refuseInput({ date }, [{ path: ["date"], message: "a date after the first" }]);
        }

        // end the series the day before, and go on from the new object
        const { before, after } = Repeat.split(repeat, since, date);
        const to = typeof start === "string" ? start : TimeZone.date(zone, start);

        return {
            series: { [name]: before },
            object: {
                ...placed,
                [name]: after === undefined ? null : Repeat.move(after, date, to),
            },
        };
    }

    /** Write the values that start an object at a time, as long as before and open if it was. */
    move(row: JsonObject, at: number, moment: Moment): JsonObject {
        // keep an object without a start where it is
        const read = this.#read(row);
        const period = read?.span.period(read.value, moment);
        if (read === undefined || period === undefined) {
            return {};
        }

        // end as long after as before
        const moved = { start: at, end: at + period.end - period.start };

        return this.#write(row, read.span.moved(read.value, moved, moment.timeZone));
    }

    /** Write the field values placing an object over a period in milliseconds. */
    values(row: JsonObject, period: TimeScale, moment: Moment): JsonObject {
        const span = this.#read(row)?.span ?? this.#first;

        return this.#write(row, span.values(period, moment.timeZone));
    }

    /** Write an object's end at a time of day, after its start. */
    endAt(row: JsonObject, time: PlainTime, moment: Moment): JsonObject {
        // leave an object without a period
        const period = this.period(row, moment);
        if (period === undefined) {
            return {};
        }

        // end on the last day of a period of days
        const zone = this.endZone(row, moment.timeZone);
        const own = isLong(period) ? TimeZone.date(zone, period.end) : undefined;
        const end = endOf(period.start, time, zone, own);

        return this.values(row, { start: period.start, end }, moment);
    }

    /** Write an object's time zones, its start and end at the same times of day in them. */
    rezone(row: JsonObject, start: TimeZone, end: TimeZone, moment: Moment): JsonObject {
        // leave an object without a period or a time zone
        const read = this.#read(row);
        const period = read?.span.period(read.value, moment);
        const { zone, endZone } = read?.span.fields ?? {};
        if (read === undefined || period === undefined || zone === undefined) {
            return {};
        }

        // start at the same time of day in the new zone
        const from = this.zone(row, moment.timeZone);
        const to = this.endZone(row, moment.timeZone);
        const date = TimeZone.date(from, period.start);
        const starts = TimeZone.instant(start, date, TimeZone.time(from, period.start));

        // end at the same time of day in the new zone
        const time = TimeZone.time(to, period.end);
        const own = isLong(period) ? TimeZone.date(to, period.end) : undefined;
        const earliest = period.end > period.start ? starts + 1 : starts;
        const moved = { start: starts, end: endOf(earliest, time, end, own) };

        return this.#write(row, {
            ...read.span.moved(read.value, moved, moment.timeZone),
            [zone]: start,
            ...(endZone === undefined ? {} : { [endZone]: end }),
        });
    }

    /** Write the period of an object as another kind of its variant, on the same days. */
    convert(row: JsonObject, kind: string, moment: Moment): JsonObject {
        // read the period, and what the other kind counts in
        const read = this.#read(row);
        const period = read?.span.period(read.value, moment);
        const to = this.#spans.find((each) => each.kind === kind);
        if (this.field === undefined || period === undefined || to === undefined) {
            return {};
        }

        // take the days of a time, the first day's morning of whole days, or the same period
        const { timeZone } = moment;
        const isFromDay = read?.span.startClock === "day";
        const isToDay = to.startClock === "day";
        const zone = this.zone(row, timeZone);
        const first = TimeZone.date(zone, period.start);
        const morning = TimeZone.instant(timeZone, first, DAY_START);
        const last = PlainDate.add(TimeZone.date(zone, Math.max(period.start, period.end - 1)), {
            days: 1,
        });
        const taken =
            isFromDay === isToDay
                ? period
                : isToDay
                  ? {
                        start: TimeZone.instant(timeZone, first, "00:00"),
                        end: TimeZone.instant(timeZone, last, "00:00"),
                    }
                  : { start: morning, end: morning + DAY_LENGTH };

        return {
            [this.field]: { kind, ...to.values(taken, timeZone), ...to.zones(timeZone) },
        };
    }

    /** Write the period of a new object: an hour from the next half hour of the reader's clock. */
    next(moment: Moment): JsonObject {
        const offset = TimeZone.offset(moment.timeZone, moment.now);
        const start = Math.ceil((moment.now + offset) / NEW_STEP) * NEW_STEP - offset;

        return this.place({ start, end: start + DAY_LENGTH }, moment);
    }

    /** Write the field values of a new object over a period, in the reader's time zone. */
    place(period: TimeScale, moment: Moment): JsonObject {
        const { timeZone } = moment;

        return this.#write(
            {},
            { ...this.#first.values(period, timeZone), ...this.#first.zones(timeZone) },
        );
    }

    /** Write the time zones a new object leaves out: the reader's, the end's as the start's. */
    zoned(row: JsonObject, timeZone: TimeZone): JsonObject {
        // leave an object without a start as it is
        const read = this.#read(row);
        if (read === undefined || (read.value[read.span.fields.start] ?? null) === null) {
            return row;
        }

        // take the end's zone from the start
        const { zone, endZone } = read.span.fields;
        const start = (zone === undefined ? undefined : read.value[zone]) ?? timeZone;
        const zones = {
            ...(zone === undefined ? {} : { [zone]: start }),
            ...(endZone === undefined ? {} : { [endZone]: read.value[endZone] ?? start }),
        };

        return { ...row, ...this.#write(row, zones) };
    }

    /** Write the condition of the objects taking place within a window. */
    within(window: TimeScale, timeZone: TimeZone): JsonCondition {
        // match the period of any kind, and every earlier object with a repeat
        const met = this.#spans.flatMap((span) => {
            // match the period itself
            const on = this.#comparison(span);
            const within = span.within(window, timeZone, on);
            const { repeat } = this;

            // match earlier objects with a repeat too
            return repeat === undefined
                ? [within]
                : [
                      within,
                      {
                          AND: [
                              span.before(window.end, timeZone, on),
                              { [repeat]: { isNotNull: true } },
                          ],
                      },
                  ];
        });
        const [only] = met;

        return met.length === 1 && only !== undefined ? only : { OR: met };
    }

    /** List the dates an object falls on within a window, each once. */
    dates(row: JsonObject, window: TimeScale, moment: Moment): PlainDate[] {
        // span each time from its first day to the day its last instant falls on
        const { timeZone } = moment;
        const first = PlainDate.epochDay(TimeZone.date(timeZone, window.start));
        const last = PlainDate.epochDay(TimeZone.date(timeZone, window.end - 1));
        const days = new Set<number>();
        for (const { start, end } of this.occurrences(row, window, moment)) {
            const from = PlainDate.epochDay(TimeZone.date(timeZone, start));
            const to = PlainDate.epochDay(TimeZone.date(timeZone, Math.max(start, end - 1)));
            for (let day = Math.max(first, from); day <= Math.min(last, to); day += 1) {
                days.add(day);
            }
        }

        return [...days]
            .toSorted((left, right) => left - right)
            .map((day) => PlainDate.fromEpochDay(day));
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
        const conditions =
            window === undefined
                ? []
                : this.#spans.map((span) => span.before(window.end, zone, this.#comparison(span)));
        const [only] = conditions;
        const before = conditions.length > 1 ? { OR: conditions } : only;
        const where =
            before === undefined
                ? query.where
                : query.where === undefined
                  ? before
                  : { AND: [query.where, before] };

        // order by the start, which kinds of a variant do not share
        const order = this.field === undefined ? { [this.property]: "asc" } : {};

        return {
            ...query,
            ...(where === undefined ? {} : { where }),
            orderBy: { ...order, ...query.orderBy },
        };
    }

    /** Read the first period, the only one without a variant. */
    get #first(): TimedSpan {
        return present(this.#spans[0], "a period");
    }

    /** Read the period of an object's kind, and the value with its fields. */
    #read(row: JsonObject): { readonly span: TimedSpan; readonly value: JsonObject } | undefined {
        // read the object's own fields
        if (this.field === undefined) {
            return { span: this.#first, value: row };
        }

        // read the members of its kind, none for a kind without a period
        const value = schema.record(schema.string(), schema.json()).safeParse(row[this.field]).data;
        const span = this.#spans.find((each) => each.kind === value?.["kind"]);

        return value === undefined || span === undefined ? undefined : { span, value };
    }

    /** Write values of a period into the object, keeping the other members of a variant. */
    #write(row: JsonObject, values: JsonObject): JsonObject {
        // write the object's own fields, else the whole variant
        const read = this.#read(row);

        return this.field === undefined
            ? values
            : { [this.field]: { kind: this.#first.kind ?? null, ...read?.value, ...values } };
    }

    /** Compare the fields of a period, those of a variant with its kind. */
    #comparison(span: TimedSpan): TimedComparison {
        const { field: variant } = this;
        const { kind } = span;

        return (name, comparison) =>
            variant === undefined || kind === undefined
                ? { [name]: comparison }
                : { [variant]: { kind, [name]: comparison } };
    }
}

/** Read the clock of a time or date field, or of an events type's time, refusing another. */
function clockOf(type: ObjectType, name: string, source: Field | undefined): TimedClock {
    // count an event's time in microseconds, a time field's in milliseconds, a date's in days
    if (type.storage === "events" && name === "time") {
        return "microsecond";
    } else if (source?.type === "time") {
        return "millisecond";
    } else if (source?.type === "date") {
        return "day";
    }

    throw new TypeError(`${type.name} is timed by '${name}', which is no time or date field`);
}

/** Whether a period lasts a day or more. */
function isLong(period: TimeScale): boolean {
    return period.end - period.start >= DAY;
}

/** Find the end at a time of day: on its own day, else on the first day from the earliest end. */
function endOf(
    earliest: number,
    time: PlainTime,
    zone: TimeZone,
    own: PlainDate | undefined,
): number {
    // take its own day, unless that is before the earliest end
    const last = own === undefined ? undefined : TimeZone.instant(zone, own, time);
    if (last !== undefined && last >= earliest) {
        return last;
    }

    // take the day of the earliest end, else the next one
    const day = TimeZone.date(zone, earliest);
    const end = TimeZone.instant(zone, day, time);

    return end >= earliest ? end : TimeZone.instant(zone, PlainDate.add(day, { days: 1 }), time);
}

/** Report whether a period meets a window, a moment at its start among them. */
function meets(period: TimeScale, window: TimeScale): boolean {
    return period.start < window.end && (period.end > window.start || period.start >= window.start);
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
function valueOf(at: number, clock: TimedClock, zone: TimeZone, isEnd: boolean): string | number {
    return clock === "day" ? TimeZone.date(zone, isEnd ? at - 1 : at) : TimeUnit.count(at, clock);
}
