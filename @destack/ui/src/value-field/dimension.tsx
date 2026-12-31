import { type NumberFormat, t } from "@destack/locale";
import { Choice, type FieldChoice } from "@destack/object";
import { schema } from "@destack/schema";
import { type Bindable, Dimension, type DimensionUnit } from "@destack/style";
import { type JSX, Show, useLocale } from "@destack/view";
import { DimensionField } from "../dimension-field/index.ts";
import { InputGroup, InputGroupAddon } from "../input-group/index.ts";
import { NumberField, NumberFieldInput } from "../number-field/index.ts";
import { contentOr } from "../render/index.ts";
import { TokenBinding } from "./bindable.tsx";
import { ValueSet, valueStyles } from "./group.tsx";
import { ChoiceInput, type InputProperties, mixedOf } from "./input.tsx";

/** Render the input of a length, or a reference to a dimension token in its place. */
export function DimensionInput(
    properties: InputProperties<Bindable<Dimension>> & {
        /** The units it offers, pixels, rem and percent by default. */
        readonly units?: readonly DimensionUnit[];
        /** The parts inside the field: its input and addons, such as a prefix that scrubs it. */
        readonly children?: JSX.Element;
    },
): JSX.Element {
    return (
        <TokenBinding
            type="dimension"
            label={properties["aria-label"]}
            disabled={properties.disabled}
            value={properties.value ?? Dimension.zero}
            onValueChange={properties.onValueChange}
            detach={(reader, reference) => reader.dimension(reference)}
            css={(length) => Dimension.css(length)}
        >
            {(length, bind) => (
                <DimensionField
                    aria-label={properties["aria-label"]}
                    units={properties.units}
                    disabled={properties.disabled === true}
                    value={length()}
                    onValueChange={properties.onValueChange}
                >
                    {contentOr(properties, () => (
                        <NumberFieldInput />
                    ))}
                    <InputGroupAddon align="inline-end">{bind}</InputGroupAddon>
                </DimensionField>
            )}
        </TokenBinding>
    );
}

/** Render the input of a number in a compact field: a mark that scrubs it, then the number. */
export function NumberInput(
    properties: InputProperties<number> & {
        /** The parts inside the field: its input and addons, such as a prefix that scrubs it. */
        readonly children?: JSX.Element;
        /** The lowest number. */
        readonly min?: number | undefined;
        /** The highest number. */
        readonly max?: number | undefined;
        /** How far a step goes. */
        readonly step?: number | undefined;
        /** How the number is written. */
        readonly format?: NumberFormat | undefined;
    },
): JSX.Element {
    const locale = useLocale();

    return (
        <NumberField
            aria-label={properties["aria-label"]}
            aria-describedby={properties["aria-describedby"]}
            placeholder={mixedOf(properties.mixed, locale)}
            min={properties.min}
            max={properties.max}
            step={properties.step}
            smallStep={properties.step}
            format={properties.format}
            required
            disabled={properties.disabled}
            readOnly={properties.readonly}
            value={properties.value}
            onValueChange={properties.onValueChange}
            onHighlightChange={properties.onHighlightChange}
        >
            <InputGroup>
                {contentOr(properties, () => (
                    <NumberFieldInput />
                ))}
            </InputGroup>
        </NumberField>
    );
}

/** A keyword, or a length under one kind, such as a sizing's fit or fixed length. */
type Keyword = { readonly kind: string; readonly length?: Bindable<Dimension> };

/** Render the input of a keyword or a length: the kind picked, and the length beside it. */
export function KeywordInput<Value extends Keyword>(
    properties: InputProperties<Value> & {
        /** The kinds it offers, each titled. */
        readonly kinds: readonly FieldChoice[];
        /** The kind that has a length. */
        readonly lengthKind: string;
        /** The schema that reads what it gives. */
        readonly schema: schema.Schema<Value>;
    },
): JSX.Element {
    // reuse the length across a change of kind, and give back what the schema reads
    const locale = useLocale();
    const give = (next: Keyword): void => properties.onValueChange(properties.schema.parse(next));
    const kind = (next: string): Keyword =>
        next === properties.lengthKind
            ? { kind: next, length: properties.value?.length ?? Dimension.zero }
            : { kind: next };

    return (
        <ValueSet aria-label={properties["aria-label"]} xstyle={valueStyles.row}>
            <ChoiceInput
                mixed={properties.mixed}
                aria-label={locale().render(t.context("label")`Kind`)}
                required
                disabled={properties.disabled}
                choices={properties.kinds.map((each) => Choice.of(each, locale()))}
                value={properties.value?.kind}
                onValueChange={(next) => give(kind(schema.string().parse(next)))}
            />
            <Show when={properties.value?.length}>
                {(length) => (
                    <DimensionInput
                        mixed={properties.mixed}
                        aria-label={locale().render(t.context("label")`Length`)}
                        disabled={properties.disabled}
                        value={length()}
                        onValueChange={(next) =>
                            give({ kind: properties.lengthKind, length: next })
                        }
                    />
                )}
            </Show>
        </ValueSet>
    );
}
