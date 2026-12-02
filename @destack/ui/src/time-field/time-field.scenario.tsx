import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { viewInteraction } from "@destack/view/scenario";
import { timeFieldReminder } from "./time-field.example.tsx";
import { TimeField } from "./time-field.tsx";

/** Type a time and choose its day period by letter. */
export const timeFieldChooseDayPeriod = defineScenario({
    of: TimeField,
    interaction: viewInteraction,
    name: "chooseDayPeriod",
    description: t`Type the hour and minute digit by digit and choose the afternoon by its letter on a 12-hour clock.`,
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
