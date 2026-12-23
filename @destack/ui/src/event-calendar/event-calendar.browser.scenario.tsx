import { defineScenario } from "@destack/scenario";
import { viewInteraction } from "@destack/view/scenario";
import { eventCalendarOverlapping } from "./event-calendar.scenario.tsx";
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
