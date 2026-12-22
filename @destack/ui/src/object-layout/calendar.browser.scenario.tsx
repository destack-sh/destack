import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { wiki } from "../test/wiki.ts";

/** Four weeks from the first date on. */
const WEEKLY = {
    rules: [{ frequency: "weekly", count: 4 }],
    firstDay: 1,
    added: [],
    skipped: [],
};

/** A space's month: a weekly sync, one called from Tokyo, and weekly days at the office. */
export const objectLayoutCalendarMonth = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "month",
    parameters: {},
    when: [
        { set: { path: "/sessions" } },
        {
            call: "session.create",
            as: "owner",
            input: {
                title: "Team sync",
                when: {
                    kind: "timed",
                    startsAt: Date.UTC(2026, 9, 5, 9),
                    endsAt: Date.UTC(2026, 9, 5, 10),
                    zone: "UTC",
                },
                repeat: WEEKLY,
            },
        },
        {
            call: "session.create",
            as: "owner",
            input: {
                // 08:00 in Tokyo is 01:00 in Zurich, and 00:00 once summer time ends there
                title: "Tokyo call",
                when: {
                    kind: "timed",
                    startsAt: Date.UTC(2026, 9, 6, 23),
                    endsAt: Date.UTC(2026, 9, 6, 23, 30),
                    zone: "Asia/Tokyo",
                },
                repeat: WEEKLY,
            },
        },
        {
            call: "session.create",
            as: "owner",
            input: {
                title: "Office days",
                when: { kind: "days", startsOn: "2026-10-08", endsOn: "2026-10-09" },
                repeat: WEEKLY,
            },
        },
    ],
    then: [{ count: { css: "[data-slot=event-calendar-event]" }, is: 12 }],
});

/** Find the events shown on a day of the month. */
const eventsOn = (date: string) => ({
    css: "[data-slot=event-calendar-event]",
    within: { css: `[role=gridcell]:has([data-date="${date}"])` },
});

/** Drag the repeat of a date onto another day, which asks how many repeats move. */
const drag = (from: string, to: string) =>
    [
        { pointerMove: { css: `[data-event$="@${from}"]` } },
        { pointerDown: {} },
        { pointerMove: { css: `[data-slot=event-calendar-day][data-date="${to}"]` } },
        { pointerUp: {} },
    ] as const;

/** Move one weekly sync to Tuesday, which leaves the others on Mondays. */
export const objectLayoutCalendarMoveOne = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "moveOne",
    from: objectLayoutCalendarMonth,
    parameters: {},
    when: [
        ...drag("2026-10-12", "2026-10-13"),
        {
            focus: { role: "button", name: "This one" },
            then: [
                { text: { css: "[data-slot=dialog-title]" }, is: "Move “Team sync”?" },
                {
                    text: { css: "[data-slot=dialog-description]" },
                    is: "Mon, 12 Oct, 11:00–12:00 → Tue, 13 Oct, 11:00–12:00",
                },
            ],
        },
        {
            click: { role: "button", name: "This one" },
            then: [{ count: { role: "dialog" }, is: 0 }],
        },
    ],
    then: [
        { texts: eventsOn("2026-10-05"), is: ["11:00Team sync"] },
        { texts: eventsOn("2026-10-12"), is: [] },
        { texts: eventsOn("2026-10-13"), is: ["11:00Team sync"] },
        { texts: eventsOn("2026-10-19"), is: ["11:00Team sync"] },
        { texts: eventsOn("2026-10-26"), is: ["10:00Team sync"] },
    ],
});

/** Move a weekly sync and the later ones to Tuesday, which leaves the earlier ones. */
export const objectLayoutCalendarMoveFollowing = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "moveFollowing",
    from: objectLayoutCalendarMonth,
    parameters: {},
    when: [
        ...drag("2026-10-19", "2026-10-20"),
        {
            click: { role: "button", name: "This and following" },
            then: [{ count: { role: "dialog" }, is: 0 }],
        },
    ],
    then: [
        { texts: eventsOn("2026-10-12"), is: ["11:00Team sync"] },
        { texts: eventsOn("2026-10-19"), is: [] },
        { texts: eventsOn("2026-10-20"), is: ["11:00Team sync"] },
        { texts: eventsOn("2026-10-26"), is: [] },
        { texts: eventsOn("2026-10-27"), is: ["10:00Team sync"] },
    ],
});

/** Move every call from Tokyo a day later, which keeps its hour there. */
export const objectLayoutCalendarMoveAll = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "moveAll",
    from: objectLayoutCalendarMonth,
    parameters: {},
    when: [
        ...drag("2026-10-14", "2026-10-15"),
        {
            click: { role: "button", name: "All" },
            then: [{ count: { role: "dialog" }, is: 0 }],
        },
    ],
    then: [
        { texts: eventsOn("2026-10-07"), is: [] },
        { texts: eventsOn("2026-10-08"), is: ["Office days", "1:00Tokyo call"] },
        { texts: eventsOn("2026-10-15"), is: ["Office days", "1:00Tokyo call"] },
        { texts: eventsOn("2026-10-29"), is: ["Office days", "0:00Tokyo call"] },
    ],
});

/** Move one pair of office days a day earlier, both days together. */
export const objectLayoutCalendarMoveDays = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "moveDays",
    from: objectLayoutCalendarMonth,
    parameters: {},
    when: [
        ...drag("2026-10-15", "2026-10-14"),
        {
            click: { role: "button", name: "This one" },
            then: [{ count: { role: "dialog" }, is: 0 }],
        },
    ],
    then: [
        { texts: eventsOn("2026-10-08"), is: ["Office days"] },
        { texts: eventsOn("2026-10-14"), is: ["Office days", "1:00Tokyo call"] },
        { texts: eventsOn("2026-10-15"), is: [] },
        { texts: eventsOn("2026-10-22"), is: ["Office days"] },
    ],
});

/** Press Delete on the repeat of a date, which asks how many repeats go. */
const remove = (date: string) =>
    [{ focus: { css: `[data-event$="@${date}"]` } }, { press: "Delete" }] as const;

/** Delete one weekly sync, which leaves the others. */
export const objectLayoutCalendarDeleteOne = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "deleteOne",
    from: objectLayoutCalendarMonth,
    parameters: {},
    when: [
        ...remove("2026-10-12"),
        {
            focus: { role: "button", name: "This one" },
            then: [
                { text: { css: "[data-slot=dialog-title]" }, is: "Delete “Team sync”?" },
                {
                    text: { css: "[data-slot=dialog-description]" },
                    is: "Mon, 12 Oct, 11:00–12:00",
                },
            ],
        },
        {
            click: { role: "button", name: "This one" },
            then: [{ count: { role: "dialog" }, is: 0 }],
        },
    ],
    then: [
        { texts: eventsOn("2026-10-05"), is: ["11:00Team sync"] },
        { texts: eventsOn("2026-10-12"), is: [] },
        { texts: eventsOn("2026-10-19"), is: ["11:00Team sync"] },
        { texts: eventsOn("2026-10-26"), is: ["10:00Team sync"] },
    ],
});

/** Delete a weekly sync and the later ones, which leaves the earlier ones. */
export const objectLayoutCalendarDeleteFollowing = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "deleteFollowing",
    from: objectLayoutCalendarMonth,
    parameters: {},
    when: [
        ...remove("2026-10-19"),
        {
            click: { role: "button", name: "This and following" },
            then: [{ count: { role: "dialog" }, is: 0 }],
        },
    ],
    then: [
        { texts: eventsOn("2026-10-05"), is: ["11:00Team sync"] },
        { texts: eventsOn("2026-10-12"), is: ["11:00Team sync"] },
        { texts: eventsOn("2026-10-19"), is: [] },
        { texts: eventsOn("2026-10-26"), is: [] },
    ],
});

/** Delete every weekly sync, which deletes the session. */
export const objectLayoutCalendarDeleteAll = defineScenario({
    of: wiki,
    interaction: viewInteraction,
    name: "deleteAll",
    from: objectLayoutCalendarMonth,
    parameters: {},
    when: [
        ...remove("2026-10-12"),
        {
            click: { role: "button", name: "All" },
            then: [{ count: { role: "alertdialog", name: "Delete “Team sync”?" }, is: 1 }],
        },
        {
            click: { role: "button", name: "Delete" },
            then: [{ count: { role: "dialog" }, is: 0 }],
        },
    ],
    then: [
        { texts: eventsOn("2026-10-05"), is: [] },
        { texts: eventsOn("2026-10-12"), is: [] },
        { texts: eventsOn("2026-10-26"), is: [] },
    ],
});
