import { PlainDate } from "@destack/schema";
import { defineScenario } from "@destack/scenario";
import { createSignal, omit } from "@destack/view";
import { Field, FieldError, FieldLabel } from "../field/index.ts";
import { DatePickerContent } from "./content.tsx";
import { DatePicker } from "./date-picker.tsx";
import { viewInteraction } from "@destack/view/scenario";

/** The day the examples count as today, fixed so their renders stay the same. */
const EXAMPLE_TODAY = "2026-10-04";

/** A date picker that sets a task's due day. */
export const datePickerDueDay = defineScenario({
    of: DatePicker,
    name: "dueDay",
    render: (properties) => {
        const [due, setDue] = createSignal<PlainDate>();

        return (
            <DatePicker
                {...omit(properties, "mode", "selected", "defaultSelected", "onSelect")}
                today={EXAMPLE_TODAY}
                selected={due()}
                onSelect={setDue}
            />
        );
    },
    when: [
        {
            set: {
                placeholder: "Pick a date",
                "aria-label": "Due date",
            },
        },
    ],
});

/** A date picker that filters notes by a span. */
export const datePickerSpan = defineScenario({
    of: DatePicker,
    name: "span",
    render: () => (
        <DatePicker
            today={EXAMPLE_TODAY}
            mode="range"
            aria-label="Edited"
            presets={[
                {
                    label: "Last 7 days",
                    value: { from: "2026-09-28", to: "2026-10-04" },
                },
                {
                    label: "Last 30 days",
                    value: { from: "2026-09-05", to: "2026-10-04" },
                },
            ]}
        />
    ),
});

/** A date picker that types or picks the day a trip starts and ends. */
export const datePickerTrip = defineScenario({
    of: DatePicker,
    name: "trip",
    render: () => (
        <DatePicker
            today={EXAMPLE_TODAY}
            mode="range"
            aria-label="Trip"
            defaultSelected={{
                from: "2026-10-12",
                to: "2026-10-16",
            }}
        />
    ),
});

/** A date picker that marks the days off in a month, counted on its trigger. */
export const datePickerDaysOff = defineScenario({
    of: DatePicker,
    name: "daysOff",
    render: () => (
        <DatePicker
            today={EXAMPLE_TODAY}
            mode="multiple"
            aria-label="Days off"
            defaultSelected={["2026-10-05", "2026-10-06"]}
        />
    ),
});

/** The due day picker with its calendar open below its fields. */
export const datePickerOpen = defineScenario({
    of: DatePicker,
    name: "open",
    render: () => (
        <DatePicker
            today={EXAMPLE_TODAY}
            aria-label="Due date"
            defaultSelected={"2026-10-12"}
            defaultOpen
        />
    ),
});

/** What a popover picks a day with: a typed day, days that people name and a calendar. */
export const datePickerContentDay = defineScenario({
    of: DatePickerContent,
    name: "day",
    render: () => {
        const [due, setDue] = createSignal<PlainDate | undefined>("2026-10-12");

        return (
            <div style={{ width: "320px" }}>
                <DatePickerContent
                    granularity="day"
                    aria-label="Due date"
                    value={due()}
                    onValueChange={setDue}
                    onPick={setDue}
                />
            </div>
        );
    },
});

/** A due day in a field that reports the day is missing. */
export const datePickerInvalid = defineScenario({
    of: DatePicker,
    name: "invalid",
    render: () => (
        <Field invalid>
            <FieldLabel>Due date</FieldLabel>
            <DatePicker today={EXAMPLE_TODAY} />
            <FieldError errors={[{ message: "pick a due date" }]} />
        </Field>
    ),
});

/** A due day in a field that takes no input while its form saves. */
export const datePickerDisabled = defineScenario({
    of: DatePicker,
    name: "disabled",
    render: () => (
        <Field disabled>
            <FieldLabel>Due date</FieldLabel>
            <DatePicker today={EXAMPLE_TODAY} />
        </Field>
    ),
});

/** Focus the calendar's day as it opens. */
export const datePickerFocusDayOnOpen = defineScenario({
    of: DatePicker,
    interaction: viewInteraction,
    name: "focusDayOnOpen",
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
