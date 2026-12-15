import { Choice } from "@destack/object";
import { t } from "@destack/locale";
import { present } from "@destack/schema";
import { LINE_STYLES, LineStyle, Stroke, STROKE_ALIGNS, StrokeAlign } from "@destack/style";
import { type JSX, Show, useLocale } from "@destack/view";
import { ValueNone, ValueSet, choices } from "./group.tsx";
import { type InputProperties, ChoiceInput } from "./input.tsx";
import { DimensionInput } from "./dimension.tsx";
import { ColorInput } from "./color.tsx";
import { FieldGroup } from "../field/field.tsx";
import { Icon } from "../icon/index.ts";
import { NumberFieldInput, NumberFieldPrefix } from "../number-field/index.ts";

/** The choices of the value's parts. */
const CHOICES = {
    style: choices(LineStyle.options, LINE_STYLES),
    align: choices(StrokeAlign.options, STROKE_ALIGNS),
};

/** The stroke a person adds, a thin black border, as design tools start one. */
const NEW_STROKE: Stroke = {
    color: "#000000",
    width: { value: 1, unit: "px" },
    style: "solid",
    align: "inside",
};

/** Render the input of a stroke: its color, width, how it is drawn and where it runs. */
export function StrokeInput(properties: InputProperties<Stroke>): JSX.Element {
    // read the stroke, a thin black border where none is given
    const locale = useLocale();
    const change = (next: Partial<Stroke>): void =>
        properties.onValueChange({
            ...present(properties.value, "the value changed"),
            ...next,
        });

    return (
        <Show
            when={properties.value}
            fallback={
                <ValueNone
                    label={properties.label}
                    aria-label={properties["aria-label"]}
                    disabled={properties.disabled}
                    onAdd={() => properties.onValueChange(NEW_STROKE)}
                />
            }
        >
            {(current) => (
                <ValueSet label={properties.label} aria-label={properties["aria-label"]}>
                    {/* Color */}
                    <FieldGroup columns={1}>
                        <ColorInput
                            mixed={properties.mixed}
                            aria-label={locale().render(t.context("label")`Color`)}
                            disabled={properties.disabled}
                            value={current().color}
                            onValueChange={(color) => change({ color })}
                        />
                    </FieldGroup>

                    {/* Where it runs, and its weight */}
                    <FieldGroup columns={2}>
                        <ChoiceInput
                            mixed={properties.mixed}
                            aria-label={locale().render(t.context("label")`Position`)}
                            required
                            disabled={properties.disabled}
                            choices={CHOICES.align.map((each) => Choice.of(each, locale()))}
                            value={current().align}
                            onValueChange={(next) => change({ align: StrokeAlign.parse(next) })}
                        />
                        <DimensionInput
                            mixed={properties.mixed}
                            aria-label={locale().render(t.context("label")`Weight`)}
                            disabled={properties.disabled === true}
                            value={current().width}
                            onValueChange={(width) => change({ width })}
                        >
                            <NumberFieldPrefix>
                                <Icon icon="spline" />
                            </NumberFieldPrefix>
                            <NumberFieldInput />
                        </DimensionInput>
                    </FieldGroup>

                    {/* How it is drawn */}
                    <FieldGroup columns={1}>
                        <ChoiceInput
                            mixed={properties.mixed}
                            aria-label={locale().render(t.context("label")`Style`)}
                            required
                            disabled={properties.disabled}
                            choices={CHOICES.style.map((each) => Choice.of(each, locale()))}
                            value={current().style}
                            onValueChange={(next) => change({ style: LineStyle.parse(next) })}
                        />
                    </FieldGroup>
                </ValueSet>
            )}
        </Show>
    );
}
