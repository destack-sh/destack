import { defineScenario } from "@destack/scenario";
import type { PlainTime } from "@destack/schema";
import { createSignal } from "@destack/view";
import { Field, FieldLabel } from "../field/index.ts";
import { TimePicker } from "./time-picker.tsx";

/** A time picker that sets the hour a daily reminder rings. */
export const timePickerReminder = defineScenario({
    of: TimePicker,
    name: "reminder",
    render: () => {
        const [time, setTime] = createSignal<PlainTime | undefined>("08:30");

        return (
            <Field>
                <FieldLabel>Reminder</FieldLabel>
                <TimePicker value={time()} onValueChange={setTime} />
            </Field>
        );
    },
});
