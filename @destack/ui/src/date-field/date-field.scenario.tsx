import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { viewInteraction } from "@destack/view/scenario";
import { dateFieldArchived, dateFieldBirthday } from "./date-field.example.tsx";
import { DateField } from "./date-field.tsx";

/** Type a date digit by digit. */
export const dateFieldTypeDigits = defineScenario({
    of: DateField,
    interaction: viewInteraction,
    name: "typeDigits",
    description: t`Type a date digit by digit, moving on to the next segment once a segment takes no more digits.`,
    from: dateFieldBirthday,
    globals: { locale: "en-US" },
    parameters: {},
    when: [
        {
            focus: { role: "spinbutton", name: "Month" },
            then: [
                { focused: {}, is: "Month" },
                { text: { role: "group", name: "Birthday" }, is: "mm/dd/yyyy" },
            ],
        },
        {
            press: "1",
            then: [
                { focused: {}, is: "Month" },
                { text: { role: "group", name: "Birthday" }, is: "01/dd/yyyy" },
            ],
        },
        {
            press: "0",
            then: [
                { focused: {}, is: "Day" },
                { text: { role: "group", name: "Birthday" }, is: "10/dd/yyyy" },
            ],
        },
        {
            press: "7",
            then: [
                { focused: {}, is: "Year" },
                { text: { role: "group", name: "Birthday" }, is: "10/07/yyyy" },
            ],
        },
        {
            press: "1",
            then: [
                { focused: {}, is: "Year" },
                { text: { role: "group", name: "Birthday" }, is: "10/07/1" },
            ],
        },
        {
            press: "9",
            then: [
                { focused: {}, is: "Year" },
                { text: { role: "group", name: "Birthday" }, is: "10/07/19" },
            ],
        },
        {
            press: "9",
            then: [
                { focused: {}, is: "Year" },
                { text: { role: "group", name: "Birthday" }, is: "10/07/199" },
            ],
        },
        {
            press: "0",
            then: [
                { focused: {}, is: "Year" },
                { text: { role: "group", name: "Birthday" }, is: "10/07/1990" },
            ],
        },
    ],
});

/** Step and clear segments with the keys. */
export const dateFieldStepSegments = defineScenario({
    of: DateField,
    interaction: viewInteraction,
    name: "stepSegments",
    description: t`Step a segment with the up and down arrow keys, wrapping at its bounds, move along the segments with the side arrow keys and clear one with Backspace.`,
    from: dateFieldArchived,
    globals: { locale: "en-US" },
    parameters: {},
    when: [
        {
            focus: { role: "spinbutton", name: "Month" },
            then: [
                { focused: {}, is: "Month" },
                { text: { role: "group", name: "Archived" }, is: "10/07/2026" },
            ],
        },
        {
            press: "ArrowUp",
            then: [
                { focused: {}, is: "Month" },
                { text: { role: "group", name: "Archived" }, is: "11/07/2026" },
            ],
        },
        {
            press: "ArrowUp",
            then: [
                { focused: {}, is: "Month" },
                { text: { role: "group", name: "Archived" }, is: "12/07/2026" },
            ],
        },
        {
            press: "ArrowUp",
            then: [
                { focused: {}, is: "Month" },
                { text: { role: "group", name: "Archived" }, is: "01/07/2026" },
            ],
        },
        {
            press: "ArrowRight",
            then: [
                { focused: {}, is: "Day" },
                { text: { role: "group", name: "Archived" }, is: "01/07/2026" },
            ],
        },
        {
            press: "Backspace",
            then: [
                { focused: {}, is: "Day" },
                { text: { role: "group", name: "Archived" }, is: "01/dd/2026" },
            ],
        },
        {
            press: "ArrowLeft",
            then: [
                { focused: {}, is: "Month" },
                { text: { role: "group", name: "Archived" }, is: "01/dd/2026" },
            ],
        },
    ],
});
