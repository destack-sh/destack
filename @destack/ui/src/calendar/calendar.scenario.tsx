import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { viewInteraction } from "@destack/view/scenario";
import { calendarLateOctober } from "./calendar.example.tsx";
import { Calendar } from "./calendar.tsx";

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
