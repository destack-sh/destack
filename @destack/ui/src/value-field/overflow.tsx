import { Choice } from "@destack/object";
import { Overflow, OVERFLOWS } from "@destack/style";
import { type JSX, useLocale } from "@destack/view";
import { choices } from "./group.tsx";
import { ChoiceInput, type InputProperties } from "./input.tsx";

/** The choices of an overflow. */
const CHOICES = choices(Overflow.options, OVERFLOWS);

/** Render the input of an overflow: what a box does with content past its edges. */
export function OverflowInput(properties: InputProperties<Overflow>): JSX.Element {
    const locale = useLocale();

    return (
        <ChoiceInput
            mixed={properties.mixed}
            aria-label={properties["aria-label"]}
            required
            disabled={properties.disabled}
            choices={CHOICES.map((each) => Choice.of(each, locale()))}
            value={properties.value ?? Overflow.initial}
            onValueChange={(next) => properties.onValueChange(Overflow.parse(next))}
        />
    );
}
