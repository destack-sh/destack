import { Button } from "../button/index.ts";
import { Choice } from "@destack/object";
import { t } from "@destack/locale";
import {
    TEXT_ALIGNS,
    TEXT_CASES,
    TEXT_DECORATIONS,
    TEXT_WRAPS,
    TextAlign,
    TextCase,
    TextDecoration,
    TextFormat,
    TextStroke,
    TextWrap,
    TRUNCATION_KINDS,
    TruncationKind,
} from "@destack/style";
import { present } from "@destack/schema";
import * as style from "@destack/style";
import { width } from "@destack/theme/tokens.stylex";
import { type JSX, Show, useLocale } from "@destack/view";
import { Icon } from "../icon/index.ts";
import { Popover, PopoverContent, PopoverTrigger } from "../popover/index.ts";
import { NumberInput, DimensionInput } from "./dimension.tsx";
import { ValueNone, ValueSet, ValueSetActions, valueStyles, choices } from "./group.tsx";
import { type InputProperties, ChoiceInput } from "./input.tsx";
import { ColorInput } from "./color.tsx";
import { ValueField } from "./value-field.tsx";
import { FieldGroup, FieldSizeContext } from "../field/field.tsx";
import { NumberFieldInput, NumberFieldPrefix } from "../number-field/index.ts";

/** The choices of the value's parts. */
const CHOICES = {
    align: choices(TextAlign.options, TEXT_ALIGNS, {
        start: "text-align-start",
        center: "text-align-center",
        end: "text-align-end",
        justify: "text-align-justify",
    }),
    case: choices(TextCase.options, TEXT_CASES),
    decoration: choices(TextDecoration.options, TEXT_DECORATIONS),
    wrap: choices(TextWrap.options, TEXT_WRAPS),
    truncation: choices(TruncationKind.options, TRUNCATION_KINDS),
};

/** The styles of a text format's popover. */
const styles = style.create({
    popover: {
        width: width.popover,
    },
});

/** The text stroke a person adds, a thin black line. */
const NEW_STROKE: TextStroke = { color: "#000000", width: { value: 1, unit: "px" } };

/** Render the input of a text format: its alignment, case, decoration, wrapping and truncation. */
export function TextFormatInput(properties: InputProperties<TextFormat>): JSX.Element {
    // read the format, the browser's where none is given
    const locale = useLocale();
    const format = (): TextFormat => properties.value ?? TextFormat.initial;
    const change = (next: Partial<TextFormat>): void =>
        properties.onValueChange({ ...format(), ...next });
    const lines = (): number | undefined => {
        const { truncation } = format();

        return truncation.kind === "lines" ? truncation.count : undefined;
    };

    return (
        <ValueSet label={properties.label} aria-label={properties["aria-label"]}>
            <ValueSetActions>
                <Popover>
                    <PopoverTrigger
                        render={(attributes) => (
                            <Button
                                {...attributes}
                                variant="ghost"
                                size="sm"
                                isIconOnly
                                aria-label={locale().render(t.context("label")`Text settings`)}
                                disabled={properties.disabled}
                            >
                                <Icon icon="sliders-horizontal" />
                            </Button>
                        )}
                    />
                    <PopoverContent
                        align="end"
                        aria-label={locale().render(t.context("label")`Text settings`)}
                        xstyle={styles.popover}
                    >
                        <FieldSizeContext value="sm">
                            <FieldGroup>
                                <ValueField
                                    mixed={false}
                                    label={locale().render(t.context("label")`Wrap`)}
                                    required
                                    disabled={properties.disabled}
                                    value={format().wrap}
                                    onValueChange={(wrap) => change({ wrap })}
                                >
                                    {(input) => (
                                        <ChoiceInput
                                            {...input}
                                            choices={CHOICES.wrap.map((each) =>
                                                Choice.of(each, locale()),
                                            )}
                                            onValueChange={(next) =>
                                                input.onValueChange(TextWrap.parse(next))
                                            }
                                        />
                                    )}
                                </ValueField>
                                <ValueField
                                    mixed={false}
                                    label={locale().render(t.context("label")`Truncation`)}
                                    required
                                    disabled={properties.disabled}
                                    value={format().truncation.kind}
                                    onValueChange={(kind) =>
                                        change({
                                            truncation:
                                                kind === "lines" ? { kind, count: 1 } : { kind },
                                        })
                                    }
                                >
                                    {(input) => (
                                        <ChoiceInput
                                            {...input}
                                            choices={CHOICES.truncation.map((each) =>
                                                Choice.of(each, locale()),
                                            )}
                                            onValueChange={(next) =>
                                                input.onValueChange(TruncationKind.parse(next))
                                            }
                                        />
                                    )}
                                </ValueField>
                                <Show when={lines()}>
                                    {(count) => (
                                        <FieldGroup columns={2}>
                                            <NumberInput
                                                mixed={properties.mixed}
                                                aria-label={locale().render(
                                                    t.context("label")`Lines`,
                                                )}

                                                min={1}
                                                step={1}
                                                disabled={properties.disabled}
                                                value={count()}
                                                onValueChange={(next) =>
                                                    change({
                                                        truncation: { kind: "lines", count: next },
                                                    })
                                                }
                                            >
                                                <NumberFieldPrefix>
                                                    <Icon icon="list" />
                                                </NumberFieldPrefix>
                                                <NumberFieldInput />
                                            </NumberInput>
                                        </FieldGroup>
                                    )}
                                </Show>
                            </FieldGroup>
                        </FieldSizeContext>
                    </PopoverContent>
                </Popover>
            </ValueSetActions>
            {/* Alignment */}
            <FieldGroup columns={1}>
                <ChoiceInput
                    mixed={properties.mixed}
                    aria-label={locale().render(t.context("label")`Align`)}
                    required
                    disabled={properties.disabled}
                    choices={CHOICES.align.map((each) => Choice.of(each, locale()))}
                    value={format().align}
                    onValueChange={(next) => change({ align: TextAlign.parse(next) })}
                />
            </FieldGroup>

            {/* Case and decoration */}
            <FieldGroup columns={2}>
                <ChoiceInput
                    mixed={properties.mixed}
                    aria-label={locale().render(t.context("label")`Case`)}
                    required
                    disabled={properties.disabled}
                    choices={CHOICES.case.map((each) => Choice.of(each, locale()))}
                    value={format().case}
                    onValueChange={(next) => change({ case: TextCase.parse(next) })}
                />
                <ChoiceInput
                    mixed={properties.mixed}
                    aria-label={locale().render(t.context("label")`Decoration`)}
                    required
                    disabled={properties.disabled}
                    choices={CHOICES.decoration.map((each) => Choice.of(each, locale()))}
                    value={format().decoration}
                    onValueChange={(next) => change({ decoration: TextDecoration.parse(next) })}
                />
            </FieldGroup>
        </ValueSet>
    );
}

/** Render the input of a text stroke: its color and width. */
export function TextStrokeInput(properties: InputProperties<TextStroke>): JSX.Element {
    // read the stroke, a thin black line where none is given
    const locale = useLocale();
    const change = (next: Partial<TextStroke>): void =>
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
                <ValueSet aria-label={properties["aria-label"]} xstyle={valueStyles.row}>
                    <ColorInput
                        mixed={properties.mixed}
                        aria-label={locale().render(t.context("label")`Color`)}
                        disabled={properties.disabled}
                        value={current().color}
                        onValueChange={(color) => change({ color })}
                    />
                    <DimensionInput
                        mixed={properties.mixed}
                        aria-label={locale().render(t.context("label")`Width`)}
                        units={["px", "em"]}
                        disabled={properties.disabled === true}
                        value={current().width}
                        onValueChange={(value) => change({ width: value })}
                    />
                </ValueSet>
            )}
        </Show>
    );
}
