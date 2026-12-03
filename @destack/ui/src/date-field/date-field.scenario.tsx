import { t } from "@destack/locale";
import { defineScenario } from "@destack/scenario";
import type { PlainDate } from "@destack/schema";
import { createSignal } from "@destack/view";
import { Field, FieldDescription, FieldLabel } from "../field/index.ts";
import { DateField } from "./date-field.tsx";
import { viewInteraction } from "@destack/view/scenario";

/** A date field that types a person's birthday, labelled and described by its field. */
export const dateFieldBirthday = defineScenario({
    of: DateField,
    name: "birthday",
    description: t`A date field that types a person's birthday, labelled and described by its field.`,
    render: (properties) => {
        const [birthday, setBirthday] = createSignal<PlainDate>();

        return (
            <Field>
                <FieldLabel>Birthday</FieldLabel>
                <DateField {...properties} value={birthday()} onValueChange={setBirthday} />
                <FieldDescription>Shown to the people you share notes with.</FieldDescription>
            </Field>
        );
    },
});

/** A date field with the day a note was archived. */
export const dateFieldArchived = defineScenario({
    of: DateField,
    name: "archived",
    description: t`A date field with the day a note was archived.`,
    render: (properties) => (
        <DateField aria-label="Archived" defaultValue={"2026-10-07"} {...properties} />
    ),
});

/** The archive date marked invalid. */
export const dateFieldArchivedInvalid = defineScenario({
    of: DateField,
    name: "archivedInvalid",
    description: t`The archive date marked invalid.`,
    render: (properties) => (
        <DateField
            aria-label="Archived"
            aria-invalid="true"
            defaultValue={"2026-10-07"}
            {...properties}
        />
    ),
});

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
