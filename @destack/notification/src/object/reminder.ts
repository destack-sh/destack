import { intersection, none, permission, relation, through } from "@destack/access";
import { space } from "@destack/account/object";
import { type Moment, type SelectRecord } from "@destack/db";
import { argument, plural, t } from "@destack/locale";
import {
    defineObject,
    field,
    nested,
    type ObjectType,
    presentable,
    type Timed,
    tracked,
} from "@destack/object";
import { type JsonObject, PlainDate, schema, type TimeScale, TimeZone } from "@destack/schema";
import { ObjectReference } from "@destack/sync";
import { defineNotification } from "../declare/notification.ts";

/** The milliseconds of a day without a clock change. */
const DAY = 86_400_000;

/** The time a reminder of a whole day counts back from. */
const MORNING = "09:00";

/** The days ahead a repeat is read, the last past a leap day's longest gap, 1896 to 1904. */
const HORIZONS = [31, 366, 8 * 366];

/** The most objects one call reminds of, a page of a large calendar. */
export const REMINDER_PAGE = 200;

/** A person's reminder before an object with a time starts, or before each object in another. */
export const reminder = defineObject(
    {
        name: "reminder",
        plural: "reminders",
        title: t`${plural(argument("count"), { one: "reminder", other: "reminders" })}`,
        icon: "bell",
        scope: space,
        fields: {
            /** The person it reminds. */
            owner: field.subject().caller().hidden(),
            /** How long before the start it reminds. */
            before: field.duration("millisecond").labeled(t.context("label")`before`, "clock"),
            /** The reminder of the parent's own parent that added it, absent for one set here. */
            source: field
                .reference((): ObjectType => reminder, { delete: "cascade" })
                .local()
                .optional()
                .hidden(),
            /** When it reminds next, stored for its controller to find, absent once past. */
            dueAt: field.time().optional().hidden(),
            /** When it last reminded, which its notification follows. */
            remindedAt: field.time().optional().hidden(),
            /** The date of the start it last reminded of. */
            date: field.date().optional().hidden(),
        },
        constraints: {
            before: {
                kind: "index",
                on: ["parent", "owner", "before", "source"],
                unique: true,
                nullsNotDistinct: true,
            },
            source: { kind: "index", on: ["source"] },
            dueAt: { kind: "index", on: ["dueAt"] },
        },
        access: {
            permissions: {
                list: permission("read"),
                read: intersection(relation("owner"), through("parent", "remind")),
                write: intersection(relation("owner"), through("parent", "remind")),
                remind: through("parent", "read"),
                schedule: none(),
            },
            reserved: ["read", "write"],
        },
        on: { trait: "timed", by: "read" },
        traits: [
            nested({ in: "any", add: "remind" }),
            tracked({ by: "read" }),
            presentable({ title: "parent" }),
        ],
    },
    (method) => ({
        create: method.create({
            permission: "remind",
            title: t.context("action")`Remind me`,
            fields: ["before"],
        }),
        update: method.update({ fields: ["before"] }),
        delete: method.delete(),
        list: method.list(),
        /** Add the reminder a person set on the parent's own parent. */
        extend: method.create({
            permission: "schedule",
            visibility: "package",
            fields: ["before", "source"],
        }),
        /** Extend the reminders of a changed object's parent to the object. */
        cover: method.mutation({
            title: t.context("action")`Cover`,
            permission: "schedule",
            target: "scope",
            visibility: "package",
            input: schema.object({
                /** The object. */
                object: ObjectReference,
            }),
            output: schema.object({}),
        }),
        /** Extend the reminder to the objects in its parent, a page at a time. */
        spread: method.mutation({
            title: t.context("action")`Spread`,
            permission: "schedule",
            visibility: "package",
            input: schema.object({
                /** The object to go on after, absent for the first page. */
                after: schema.string().exactOptional(),
            }),
            output: schema.object({
                /** The last object of a full page, absent once done. */
                after: schema.string().exactOptional(),
            }),
        }),
        /** Remind of a start that came due, and find the next. */
        schedule: method.mutation({
            title: t.context("action")`Schedule`,
            permission: "schedule",
            visibility: "package",
        }),
    }),
);

/** A reminder as its table stores it. */
export type Reminder = SelectRecord<typeof reminder.table>;

/** A start to remind of. */
export interface ReminderStart {
    /** The date it starts on, in the object's time zone. */
    readonly date: PlainDate;
    /** When to remind of it. */
    readonly dueAt: number;
}

/** The starts reminders remind of. */
export const Reminder = {
    /** Find the first start due at or after a time, absent for none. */
    next(times: Timed, row: JsonObject, before: number, moment: Moment): ReminderStart | undefined {
        // look further ahead until a repeat is due
        const horizons = times.repeats(row) === undefined ? [Infinity] : HORIZONS;
        for (const days of horizons) {
            const window = { start: moment.now, end: moment.now + before + days * DAY };
            const starts = Reminder.starts(times, row, before, window, moment);
            const next = starts.find(({ dueAt }) => dueAt >= moment.now);
            if (next !== undefined) {
                return next;
            }
        }

        return undefined;
    },

    /**
     * Find the last start due by now for a reminder set to a time, absent for none.
     *
     * A morning comes up to a day earlier once the person moves to a time zone further east.
     */
    due(
        times: Timed,
        row: JsonObject,
        before: number,
        dueAt: number,
        moment: Moment,
    ): ReminderStart | undefined {
        const since = dueAt - DAY;
        const window = { start: since, end: moment.now + before + DAY };

        return Reminder.starts(times, row, before, window, moment).findLast(
            (each) => each.dueAt > since && each.dueAt <= moment.now,
        );
    },

    /** List the starts within a window, each with when to remind of it. */
    starts(
        times: Timed,
        row: JsonObject,
        before: number,
        window: TimeScale,
        moment: Moment,
    ): ReminderStart[] {
        return times.occurrences(row, window, moment).map((each) => ({
            date: each.date,
            dueAt: each.isWholeDay
                ? Reminder.morning(each.date, before, moment)
                : each.start - before,
        }));
    },

    /** Count back from the morning of a whole day, whole days at the same time of day. */
    morning(date: PlainDate, before: number, moment: Moment): number {
        const days = Math.floor(before / DAY);
        const day = PlainDate.add(date, { days: -days });

        return TimeZone.instant(TimeZone.parse(moment.timeZone), day, MORNING) - (before % DAY);
    },
};

/** An object the recipient asked to be reminded of starts soon. */
export const reminded = defineNotification({
    name: "reminder",
    title: t.context("title")`Reminders`,
    description: t`Something you asked to be reminded of starts soon.`,
    icon: "alarm-clock",
    interruption: "timeSensitive",
    content: { title: t`${argument("title")}` },
    summary: t`${plural(argument("count"), { one: "# reminder", other: "# reminders" })}`,
    on: {
        object: reminder,
        when: { field: "remindedAt" },
        audience: { kind: "field", field: "owner", reason: "reminder" },
    },
});
