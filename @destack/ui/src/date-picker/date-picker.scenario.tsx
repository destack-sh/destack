import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { viewInteraction } from "@destack/view/scenario";
import { datePickerTrip } from "./date-picker.example.tsx";
import { DatePicker } from "./date-picker.tsx";

/** Focus the calendar's day as it opens. */
export const datePickerFocusDayOnOpen = defineScenario({
    of: DatePicker,
    interaction: viewInteraction,
    name: "focusDayOnOpen",
    description: t`Move the focus onto the calendar's focused day, the range's start, as the calendar opens.`,
    from: datePickerTrip,
    globals: { locale: "en-US" },
    parameters: {},
    when: [
        {
            click: { role: "button", name: "Pick a date" },
            then: [{ focused: {}, is: "Monday, October 12, 2026" }],
        },
    ],
});
