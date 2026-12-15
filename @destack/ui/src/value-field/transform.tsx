import { t } from "@destack/locale";
import { Transform } from "@destack/style";
import { type JSX, useLocale } from "@destack/view";
import { FieldGroup } from "../field/field.tsx";
import { Icon } from "../icon/index.ts";
import { ValueSet } from "./group.tsx";
import type { InputProperties } from "./input.tsx";
import { DimensionInput, NumberInput } from "./dimension.tsx";
import { NumberFieldInput, NumberFieldPrefix } from "../number-field/index.ts";

/** Render the input of a transform: its move, turn and scale. */
export function TransformInput(properties: InputProperties<Transform>): JSX.Element {
    // read the transform, none where none is given
    const locale = useLocale();
    const transform = (): Transform => properties.value ?? Transform.initial;
    const change = (next: Partial<Transform>): void =>
        properties.onValueChange({ ...transform(), ...next });

    return (
        <ValueSet label={properties.label} aria-label={properties["aria-label"]}>
            {/* Position and rotation */}
            <FieldGroup columns={3}>
                <DimensionInput
                    mixed={properties.mixed}
                    aria-label={locale().render(t.context("label")`Across`)}
                    disabled={properties.disabled === true}
                    value={transform().x}
                    onValueChange={(x) => change({ x })}
                >
                    <NumberFieldPrefix>X</NumberFieldPrefix>
                    <NumberFieldInput />
                </DimensionInput>
                <DimensionInput
                    mixed={properties.mixed}
                    aria-label={locale().render(t.context("label")`Down`)}
                    disabled={properties.disabled === true}
                    value={transform().y}
                    onValueChange={(y) => change({ y })}
                >
                    <NumberFieldPrefix>Y</NumberFieldPrefix>
                    <NumberFieldInput />
                </DimensionInput>
                <NumberInput
                    mixed={properties.mixed}
                    aria-label={locale().render(t.context("label")`Rotation`)}
                    min={-360}
                    max={360}
                    format={{ style: "unit", unit: "degree", unitDisplay: "narrow" }}
                    disabled={properties.disabled}
                    value={transform().rotate}
                    onValueChange={(rotate) => change({ rotate })}
                >
                    <NumberFieldPrefix>
                        <Icon icon="rotate-cw" />
                    </NumberFieldPrefix>
                    <NumberFieldInput />
                </NumberInput>
            </FieldGroup>

            {/* Scale */}
            <ValueSet label={locale().render(t.context("label")`Scale`)}>
                <FieldGroup columns={2}>
                    <NumberInput
                        mixed={properties.mixed}
                        aria-label={locale().render(t.context("label")`Width scale`)}
                        step={0.1}
                        disabled={properties.disabled}
                        value={transform().scaleX}
                        onValueChange={(scaleX) => change({ scaleX })}
                    >
                        <NumberFieldPrefix>W</NumberFieldPrefix>
                        <NumberFieldInput />
                    </NumberInput>
                    <NumberInput
                        mixed={properties.mixed}
                        aria-label={locale().render(t.context("label")`Height scale`)}
                        step={0.1}
                        disabled={properties.disabled}
                        value={transform().scaleY}
                        onValueChange={(scaleY) => change({ scaleY })}
                    >
                        <NumberFieldPrefix>H</NumberFieldPrefix>
                        <NumberFieldInput />
                    </NumberInput>
                </FieldGroup>
            </ValueSet>
        </ValueSet>
    );
}
