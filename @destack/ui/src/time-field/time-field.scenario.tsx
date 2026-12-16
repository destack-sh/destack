import * as style from "@destack/style";
import { defineScenario } from "@destack/scenario";
import type { PlainTime } from "@destack/schema";
import { space } from "@destack/theme/tokens.stylex";
import { createSignal } from "@destack/view";
import { DatePicker } from "../date-picker/index.ts";
import { Field, FieldLabel } from "../field/index.ts";
import { TimeField } from "./time-field.tsx";
import { viewInteraction } from "@destack/view/scenario";

/** The row of a day and a time. */
const styles = style.create({
    row: { display: "flex", gap: space[2] },
});

/** A time field that sets the hour a daily reminder rings. */
export const timeFieldReminder = defineScenario({
    of: TimeField,
    name: "reminder",
    render: (properties) => {
        const [time, setTime] = createSignal<PlainTime>("08:30");

        return (
            <Field>
                <FieldLabel>Reminder</FieldLabel>
                <TimeField {...properties} value={time()} onValueChange={setTime} />
            </Field>
        );
    },
});

/** A date picker beside a time field that schedule a note's reminder at a day and time. */
export const timeFieldBesideDatePicker = defineScenario({
    of: TimeField,
    name: "besideDatePicker",
    render: (properties) => (
        <div {...style.attrs(styles.row)}>
            <DatePicker aria-label="Remind on" defaultSelected={"2026-10-09"} />
            <TimeField {...properties} />
        </div>
    ),
    when: [
        {
            set: {
                "aria-label": "Remind at",
                defaultValue: "09:00",
            },
        },
    ],
});

/** Type a time and choose its day period by letter. */
export const timeFieldChooseDayPeriod = defineScenario({
    of: TimeField,
    interaction: viewInteraction,
    name: "chooseDayPeriod",
    from: timeFieldReminder,
    globals: { locale: "en-US" },
    parameters: {},
    when: [
        {
            focus: { role: "spinbutton", name: "Hour" },
            then: [
                { focused: {}, is: "Hour" },
                { text: { role: "group", name: "Reminder" }, is: "08:30 AM" },
            ],
        },
        {
            press: "9",
            then: [
                { focused: {}, is: "Minute" },
                { text: { role: "group", name: "Reminder" }, is: "09:30 AM" },
            ],
        },
        {
            press: "4",
            then: [
                { focused: {}, is: "Minute" },
                { text: { role: "group", name: "Reminder" }, is: "09:04 AM" },
            ],
        },
        {
            press: "5",
            then: [
                { focused: {}, is: "AM/PM" },
                { text: { role: "group", name: "Reminder" }, is: "09:45 AM" },
            ],
        },
        {
            press: "p",
            then: [
                { focused: {}, is: "AM/PM" },
                { text: { role: "group", name: "Reminder" }, is: "09:45 PM" },
            ],
        },
    ],
});
