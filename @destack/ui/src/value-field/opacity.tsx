import opacityIcon from "@destack/icon/phosphor/drop-half";
import { Opacity } from "@destack/style";
import type { JSX } from "@destack/view";
import { FieldGroup } from "../field/field.tsx";
import { Icon } from "../icon/index.ts";
import { Slider } from "../slider/index.ts";
import { NumberInput } from "./dimension.tsx";
import { ValueSet, valueStyles } from "./group.tsx";
import type { InputProperties } from "./input.tsx";
import { NumberFieldInput, NumberFieldPrefix } from "../number-field/index.ts";

/** The steps of an opacity, one percent each. */
const STEP = 0.01;

/** Render the input of an opacity: a slider from none to all, and its percent typed beside it. */
export function OpacityInput(properties: InputProperties<Opacity>): JSX.Element {
    // read the opacity, opaque where none is given
    const opacity = (): Opacity => properties.value ?? Opacity.initial;
    const label = (): string => properties.label ?? properties["aria-label"] ?? "";

    return (
        <ValueSet label={properties.label} aria-label={properties["aria-label"]}>
            <FieldGroup columns={3}>
                {/* Slider across two cells, the percent in the third */}
                <Slider
                    xstyle={valueStyles.wide}
                    aria-label={label()}
                    min={0}
                    max={1}
                    step={STEP}
                    format={{ style: "percent" }}
                    disabled={properties.disabled}
                    value={[opacity()]}
                    onValueChange={([next]) => {
                        if (next !== undefined) {
                            properties.onValueChange(next);
                        }
                    }}
                />
                <NumberInput
                    aria-label={label()}
                    min={0}
                    max={1}
                    step={STEP}
                    format={{ style: "percent" }}
                    disabled={properties.disabled}
                    value={opacity()}
                    onValueChange={(next) => properties.onValueChange(next)}
                >
                    <NumberFieldPrefix>
                        <Icon icon={opacityIcon} />
                    </NumberFieldPrefix>
                    <NumberFieldInput />
                </NumberInput>
            </FieldGroup>
        </ValueSet>
    );
}
