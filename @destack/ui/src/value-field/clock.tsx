import { PlainTime } from "@destack/schema";
import type { JSX } from "@destack/view";
import { TimePicker } from "../time-picker/index.ts";
import type { ValueInputProperties } from "./value-field.tsx";

/** Render a time of day as its hour and minute. */
export function PlainTimeInput(properties: ValueInputProperties): JSX.Element {
    return (
        <TimePicker
            aria-label={properties["aria-label"]}
            aria-describedby={properties["aria-describedby"]}
            disabled={properties.disabled === true}
            required={properties.required}
            value={PlainTime.safeParse(properties.value).data}
            onValueChange={properties.onValueChange}
        />
    );
}
