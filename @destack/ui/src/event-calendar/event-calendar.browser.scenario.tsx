import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { viewInteraction } from "@destack/view/scenario";
import { EventCalendar } from "./event-calendar.tsx";
import { eventCalendarLaunchMonth, eventCalendarWorkWeek } from "./event-calendar.example.tsx";

/** The title of the calendar's shown range. */
const title = { css: "[data-slot=event-calendar-title] > :first-child" };

/** Move through a month's days with the arrows and to the next month with Page Down. */
export const eventCalendarMoveDaysWithKeys = defineScenario({
    of: EventCalendar,
    interaction: viewInteraction,
    name: "moveDaysWithKeys",
    description: t`Move through a month's days with the arrows, and a month on with Page Down.`,
    from: eventCalendarLaunchMonth,
    parameters: {},
    when: [
        {
            focus: { role: "button", name: "Wednesday, November 18, 2026" },
            then: [{ text: title, is: "November 2026" }],
        },
        { press: "ArrowRight", then: [{ focused: {}, is: "Thursday, November 19, 2026" }] },
        {
            press: "PageDown",
            then: [
                { focused: {}, is: "Saturday, December 19, 2026" },
                { text: title, is: "December 2026" },
            ],
        },
    ],
});

/** Page a work week past its weekend. */
export const eventCalendarPageWorkWeeks = defineScenario({
    of: EventCalendar,
    interaction: viewInteraction,
    name: "pageWorkWeeks",
    description: t`Page a work week to the next, its weekend left out of the title and the columns.`,
    from: eventCalendarWorkWeek,
    parameters: {},
    when: [
        {
            focus: { role: "button", name: "Next" },
            then: [
                { text: title, is: "Nov 16 – 20, 2026" },
                { count: { css: "[data-slot=event-calendar-column]" }, is: 5 },
            ],
        },
        {
            click: { role: "button", name: "Next" },
            then: [{ text: title, is: "Nov 23 – 27, 2026" }],
        },
    ],
});
