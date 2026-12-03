import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import { PlainDate } from "@destack/schema";
import { createSignal, omit } from "@destack/view";
import { Calendar } from "./calendar.tsx";
import type { DateRange } from "./selection.ts";
import { viewInteraction } from "@destack/view/scenario";

/** The day the trip example takes as today, fixed so its render stays the same. */
const TRIP_TODAY = "2026-10-04";

/** Report whether a day lies before the trip example's today. */
function isPast(day: PlainDate): boolean {
    return PlainDate.compare(day, TRIP_TODAY) < 0;
}

/** A calendar that picks the days of a trip, past days disabled. */
export const calendarTripDays = defineScenario({
    of: Calendar,
    name: "tripDays",
    description: t`A calendar that picks the days of a trip, past days disabled.`,
    render: (properties) => {
        const [trip, setTrip] = createSignal<DateRange | undefined>(undefined);

        return (
            <Calendar
                {...omit(properties, "mode", "selected", "defaultSelected", "onSelect")}
                mode="range"
                selected={trip()}
                onSelect={setTrip}
                isDateUnavailable={isPast}
                today={TRIP_TODAY}
            />
        );
    },
    when: [
        {
            set: {
                numberOfMonths: 1,
                showWeekNumber: false,
            },
        },
    ],
});

/** A calendar at the end of October with the thirtieth selected and the fourth as today. */
export const calendarLateOctober = defineScenario({
    of: Calendar,
    name: "lateOctober",
    description: t`A calendar at the end of October with the thirtieth selected and the fourth as today.`,
    render: (properties) => (
        <Calendar
            numberOfMonths={properties.numberOfMonths}
            captionLayout={properties.captionLayout}
            showWeekNumber={properties.showWeekNumber}
            defaultSelected={"2026-10-30"}
            today={"2026-10-04"}
        />
    ),
});

/** A calendar that picks a stay across two months shown side by side. */
export const calendarStayTwoMonths = defineScenario({
    of: Calendar,
    name: "stayTwoMonths",
    description: t`A calendar that picks a stay across two months shown side by side.`,
    render: (properties) => (
        <Calendar
            numberOfMonths={properties.numberOfMonths}
            captionLayout={properties.captionLayout}
            showWeekNumber={properties.showWeekNumber}
            mode="range"
            defaultSelected={{
                from: "2026-10-28",
                to: "2026-11-03",
            }}
            today={"2026-10-04"}
        />
    ),
    when: [{ set: { numberOfMonths: 2 } }],
});

/** A birthday calendar with month and year pickers, numbered weeks and no later day than today. */
export const calendarBirthday = defineScenario({
    of: Calendar,
    name: "birthday",
    description: t`A birthday calendar with month and year pickers, numbered weeks and no later day than today.`,
    render: (properties) => (
        <Calendar
            numberOfMonths={properties.numberOfMonths}
            captionLayout={properties.captionLayout}
            showWeekNumber={properties.showWeekNumber}
            showOutsideDays={false}
            max={"2026-10-04"}
            today={"2026-10-04"}
            defaultMonth={"1990-06-01"}
        />
    ),
    when: [{ set: { captionLayout: "dropdown", showWeekNumber: true } }],
});

/** Move a calendar's focused day with the keys in Austria. */
export const calendarMoveFocusedDay = defineScenario({
    of: Calendar,
    interaction: viewInteraction,
    name: "moveFocusedDay",
    description: t`Move the focused day with arrows, Home, End, Page Up and Page Down, crossing months.`,
    from: calendarLateOctober,
    globals: { locale: "de-AT" },
    parameters: {},
    when: [
        {
            focus: { role: "button", name: "Freitag, 30. Oktober 2026" },
            then: [
                { focused: {}, is: "Freitag, 30. Oktober 2026" },
                { text: { role: "heading" }, is: "Oktober 2026" },
            ],
        },
        {
            press: "ArrowRight",
            then: [
                { focused: {}, is: "Samstag, 31. Oktober 2026" },
                { text: { role: "heading" }, is: "Oktober 2026" },
            ],
        },
        {
            press: "ArrowRight",
            then: [
                { focused: {}, is: "Sonntag, 1. November 2026" },
                { text: { role: "heading" }, is: "November 2026" },
            ],
        },
        {
            press: "ArrowDown",
            then: [
                { focused: {}, is: "Sonntag, 8. November 2026" },
                { text: { role: "heading" }, is: "November 2026" },
            ],
        },
        {
            press: "Home",
            then: [
                { focused: {}, is: "Montag, 2. November 2026" },
                { text: { role: "heading" }, is: "November 2026" },
            ],
        },
        {
            press: "End",
            then: [
                { focused: {}, is: "Sonntag, 8. November 2026" },
                { text: { role: "heading" }, is: "November 2026" },
            ],
        },
        {
            press: "PageUp",
            then: [
                { focused: {}, is: "Donnerstag, 8. Oktober 2026" },
                { text: { role: "heading" }, is: "Oktober 2026" },
            ],
        },
        {
            press: "ArrowUp",
            then: [
                { focused: {}, is: "Donnerstag, 1. Oktober 2026" },
                { text: { role: "heading" }, is: "Oktober 2026" },
            ],
        },
        {
            press: "ArrowLeft",
            then: [
                { focused: {}, is: "Mittwoch, 30. September 2026" },
                { text: { role: "heading" }, is: "September 2026" },
            ],
        },
    ],
});
