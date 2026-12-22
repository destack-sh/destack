import { present } from "@destack/schema";
import { expect, test } from "@destack/test";
import { meeting } from "../test/notes.ts";
import { Reminder } from "./reminder.ts";

/** The milliseconds of a minute. */
const MINUTE = 60_000;

/** The milliseconds of a day. */
const DAY = 1440 * MINUTE;

/** A meeting at 10:00 in Zurich on Friday 23 October 2026, two days before the clocks change. */
const TIMED = {
    kind: "timed",
    startsAt: Date.parse("2026-10-23T10:00+02:00"),
    endsAt: Date.parse("2026-10-23T10:30+02:00"),
    zone: "Europe/Zurich",
};

/** A repeat every week. */
const WEEKLY = { rules: [{ frequency: "weekly" }], firstDay: 1, added: [], skipped: [] };

/** A meeting on the whole of Monday 26 October 2026. */
const DAILY = { kind: "days", startsOn: "2026-10-26", endsOn: "2026-10-26" };

test.for([
    {
        title: "ten minutes before",
        row: { when: TIMED, repeat: null },
        before: 10 * MINUTE,
        now: "2026-10-23T09:00+02:00",
        next: ["2026-10-23", "2026-10-23T07:50:00.000Z"],
    },
    {
        title: "nothing once due",
        row: { when: TIMED, repeat: null },
        before: 10 * MINUTE,
        now: "2026-10-23T09:51+02:00",
        next: undefined,
    },
    {
        title: "the next week across a clock change",
        row: { when: TIMED, repeat: WEEKLY },
        before: 10 * MINUTE,
        now: "2026-10-23T09:51+02:00",
        next: ["2026-10-30", "2026-10-30T08:50:00.000Z"],
    },
    {
        title: "nine on a whole day",
        row: { when: DAILY, repeat: null },
        before: 0,
        now: "2026-10-23T09:00+02:00",
        next: ["2026-10-26", "2026-10-26T08:00:00.000Z"],
    },
    {
        title: "nine two days before a whole day across a clock change",
        row: { when: DAILY, repeat: null },
        before: 2 * DAY,
        now: "2026-10-23T09:00+02:00",
        next: ["2026-10-26", "2026-10-24T07:00:00.000Z"],
    },
])("find $title", ({ row, before, now, next }) => {
    const moment = { now: Date.parse(now), timeZone: "Europe/Zurich" };
    const times = present(meeting.timed, "the times of meetings");
    const found = Reminder.next(times, row, before, moment);

    expect(found && [found.date, new Date(found.dueAt).toISOString()]).toEqual(next);
});

test.for([
    {
        title: "the morning at its time",
        dueAt: "2026-10-26T09:00+01:00",
        now: "2026-10-26T09:00+01:00",
        timeZone: "Europe/Zurich",
        date: "2026-10-26",
    },
    {
        title: "a morning that passed in a time zone further east",
        dueAt: "2026-10-26T09:00+01:00",
        now: "2026-10-26T09:00+01:00",
        timeZone: "Asia/Tokyo",
        date: "2026-10-26",
    },
    {
        title: "nothing before the morning in a time zone further west",
        dueAt: "2026-10-26T09:00+01:00",
        now: "2026-10-26T09:00+01:00",
        timeZone: "America/New_York",
        date: undefined,
    },
])("find due $title", ({ dueAt, now, timeZone, date }) => {
    const moment = { now: Date.parse(now), timeZone };
    const times = present(meeting.timed, "the times of meetings");
    const row = { when: DAILY, repeat: null };
    const found = Reminder.due(times, row, 0, Date.parse(dueAt), moment);

    expect(found?.date).toEqual(date);
});
