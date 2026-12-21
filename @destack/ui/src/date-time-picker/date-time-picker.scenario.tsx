import { defineScenario } from "@destack/scenario";
import { createSignal } from "@destack/view";
import { viewInteraction } from "@destack/view/scenario";
import { DateTimePicker } from "./date-time-picker.tsx";

/** The instant the example starts at, 4 October 2026 at 15:30 UTC. */
const EXAMPLE_START = Date.UTC(2026, 9, 4, 15, 30);

/** A date time picker that sets when a reminder fires, its picked day keeping the time. */
export const dateTimePickerReminder = defineScenario({
    of: DateTimePicker,
    interaction: viewInteraction,
    name: "reminder",
    render: () => {
        const [at, setAt] = createSignal<number | undefined>(EXAMPLE_START);

        return (
            <>
                <DateTimePicker aria-label="Remind at" value={at()} onValueChange={setAt} />
                <output>{String(at())}</output>
            </>
        );
    },
    when: [
        {
            click: { role: "button", name: "Pick a date" },
            then: [{ count: { role: "grid" }, is: 1 }],
        },
        {
            click: { role: "button", name: "Thursday, 15 October 2026" },
            then: [
                { count: { role: "grid" }, is: 0 },
                { texts: { role: "status" }, is: [String(Date.UTC(2026, 9, 15, 15, 30))] },
            ],
        },
    ],
});
