import { Duration } from "@destack/schema";
import type { Bindable } from "@destack/style";
import type { IconBodies } from "@destack/icon";
import type { JSX } from "@destack/view";
import { Icon } from "../icon/index.ts";
import { InputGroup, InputGroupAddon } from "../input-group/index.ts";
import { NumberField, NumberFieldInput, NumberFieldPrefix } from "../number-field/index.ts";
import { TokenBinding } from "./bindable.tsx";
import type { InputProperties } from "./input.tsx";

/** The milliseconds of a second, as a person types seconds. */
const MILLISECONDS_PER_SECOND = 1000;

/** Render a time as one field typed in milliseconds or seconds, such as `200ms`. */
export function TimeInput(
    properties: InputProperties<Bindable<Duration>> & {
        /** The icon at the field's start. */
        readonly icon: IconBodies;
    },
): JSX.Element {
    // write the time in milliseconds, reading seconds where a person types them
    let typed: string | undefined;
    const give = (value: number): void => {
        const scale = typed === "s" ? MILLISECONDS_PER_SECOND : 1;
        properties.onValueChange(Duration.of(Math.round(value * scale), "milliseconds"));
    };

    return (
        <TokenBinding
            type="duration"
            label={properties["aria-label"]}
            disabled={properties.disabled}
            value={properties.value ?? Duration.of(0, "milliseconds")}
            onValueChange={properties.onValueChange}
            detach={(probe, reference) => probe.duration(reference)}
        >
            {(time, bind) => (
                <NumberField
                    aria-label={properties["aria-label"]}
                    min={0}
                    units={["ms", "s"]}
                    unit="ms"
                    disabled={properties.disabled}
                    value={Duration.milliseconds(time() ?? {})}
                    onUnitChange={(unit) => (typed = unit)}
                    onValueChange={(next) => next !== undefined && give(next)}
                    onValueCommitted={() => (typed = undefined)}
                >
                    <InputGroup>
                        <NumberFieldPrefix label={properties["aria-label"] ?? ""}>
                            <Icon icon={properties.icon} />
                        </NumberFieldPrefix>
                        <NumberFieldInput />
                        <InputGroupAddon align="inline-end">{bind}</InputGroupAddon>
                    </InputGroup>
                </NumberField>
            )}
        </TokenBinding>
    );
}
