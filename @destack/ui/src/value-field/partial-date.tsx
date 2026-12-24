import { PartialDate } from "@destack/schema";
import type { JSX } from "@destack/view";
import { DateField } from "../date-field/index.ts";
import type { ValueInputProperties } from "./value-field.tsx";

/** Render a date as its year, month and day, an empty year for a day without one. */
export function PartialDateInput(properties: ValueInputProperties): JSX.Element {
    return (
        <DateField
            isYearOptional
            aria-label={properties["aria-label"]}
            aria-describedby={properties["aria-describedby"]}
            disabled={properties.disabled === true}
            required={properties.required}
            value={PartialDate.safeParse(properties.value).data}
            onValueChange={(value) => properties.onValueChange(value)}
        />
    );
}
