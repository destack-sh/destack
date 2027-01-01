import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { eventCalendarMonth, eventCalendarOverlapping } from "./event-calendar.scenario.tsx";
import { EventCalendar } from "./index.ts";

/** The blocks that count events. */
const COUNTS = { css: "[data-slot=event-calendar-count]" } as const;

/** The drawn events. */
const TIMED = { css: "[data-slot=event-calendar-timed]" } as const;

/** Count the events on a phone, then open their day. */
export const eventCalendarCountPhone = defineScenario({
    of: EventCalendar,
    interaction: viewInteraction,
    name: "countPhone",
    from: eventCalendarOverlapping,
    globals: { device: "phone" },
    parameters: {},
    when: [
        {
            wait: 0,
            then: [
                { count: COUNTS, is: 1 },
                { count: TIMED, is: 2 },
            ],
        },
        {
            click: COUNTS,
            then: [
                { count: COUNTS, is: 0 },
                { count: TIMED, is: 4 },
            ],
        },
    ],
});

/** Draw all four events on a desktop. */
export const eventCalendarDrawAll = defineScenario({
    of: EventCalendar,
    interaction: viewInteraction,
    name: "drawAll",
    from: eventCalendarOverlapping,
    globals: { device: "desktop" },
    parameters: {},
    when: [
        {
            wait: 0,
            then: [
                { count: COUNTS, is: 0 },
                { count: TIMED, is: 6 },
            ],
        },
    ],
});

/** The days a new event covers, one part in each week. */
const SWEEP = { css: "[data-slot=event-calendar-month-sweep]" } as const;

/** A point of a day below its events. */
const ROOM = { x: 100, y: 60 } as const;

/** Find a day in the month. */
const day = (date: string) => ({ css: `[data-slot=event-calendar-day][data-date="${date}"]` });

/** Sweep a new event over two weeks of a month, backwards. */
export const eventCalendarSweepMonth = defineScenario({
    of: EventCalendar,
    interaction: viewInteraction,
    name: "sweepMonth",
    from: eventCalendarMonth,
    globals: { device: "desktop" },
    parameters: {},
    when: [
        { pointerMove: day("2026-11-10"), position: ROOM },
        { pointerDown: {} },
        { pointerMove: day("2026-11-06"), position: ROOM },
        {
            pointerMove: day("2026-11-05"),
            position: ROOM,
            then: [
                { count: SWEEP, is: 2 },
                { text: { ...SWEEP, nth: 0 }, is: "5–10 Nov" },
            ],
        },
        { pointerUp: {}, then: [{ count: SWEEP, is: 0 }] },
    ],
});
