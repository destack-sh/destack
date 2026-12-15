import { Button } from "../button/index.ts";
import { Choice } from "@destack/object";
import { t } from "@destack/locale";
import { Filter, FILTER_KINDS, FilterKind } from "@destack/style";
import { type JSX, Show, useLocale } from "@destack/view";
import { Icon } from "../icon/index.ts";
import { ValueStack, ValueSet, ValueSetActions, valueStyles, choices } from "./group.tsx";
import { type InputProperties, ChoiceInput } from "./input.tsx";
import { DimensionInput, NumberInput } from "./dimension.tsx";
import { NumberFieldInput, NumberFieldPrefix } from "../number-field/index.ts";

/** The choices of the value's parts. */
const CHOICES = {
    kind: choices(FilterKind.options, FILTER_KINDS),
};

/** Render the input of a filter: its kind, and its radius, angle or amount. */
export function FilterInput(properties: InputProperties<Filter>): JSX.Element {
    // read the filter, a slight blur where none is given
    const locale = useLocale();
    const filter = (): Filter => properties.value ?? Filter.of("blur");
    const give = (next: Filter): void => properties.onValueChange(next);

    // read the kind's number, none for the other kinds
    const radius = () => {
        const current = filter();

        return current.kind === "blur" ? current.radius : undefined;
    };
    const angle = () => {
        const current = filter();

        return current.kind === "hue-rotate" ? current.angle : undefined;
    };
    const amount = () => {
        const current = filter();

        return "amount" in current ? current : undefined;
    };

    return (
        <ValueSet aria-label={properties["aria-label"]} xstyle={valueStyles.grid}>
            {/* Kind */}
            <ChoiceInput
                mixed={properties.mixed}
                aria-label={locale().render(t.context("label")`Kind`)}
                required
                disabled={properties.disabled}
                choices={CHOICES.kind.map((each) => Choice.of(each, locale()))}
                value={filter().kind}
                onValueChange={(next) => give(Filter.of(FilterKind.parse(next)))}
            />

            {/* Radius, angle or amount, each kept while its kind stays */}
            <Show when={radius()}>
                {(blur) => (
                    <DimensionInput
                        mixed={properties.mixed}
                        aria-label={locale().render(t.context("label")`Radius`)}
                        units={["px", "rem"]}
                        disabled={properties.disabled === true}
                        value={blur()}
                        onValueChange={(next) => give({ kind: "blur", radius: next })}
                    />
                )}
            </Show>
            <Show when={angle()}>
                {(turn) => (
                    <NumberInput
                        mixed={properties.mixed}
                        aria-label={locale().render(t.context("label")`Angle`)}
                        format={{ style: "unit", unit: "degree", unitDisplay: "narrow" }}
                        disabled={properties.disabled}
                        value={turn()}
                        onValueChange={(next) => give({ kind: "hue-rotate", angle: next })}
                    >
                        <NumberFieldPrefix>
                            <Icon icon="rotate-cw" />
                        </NumberFieldPrefix>
                        <NumberFieldInput />
                    </NumberInput>
                )}
            </Show>
            <Show when={amount()}>
                {(scaled) => (
                    <NumberInput
                        mixed={properties.mixed}
                        aria-label={locale().render(t.context("label")`Amount`)}
                        min={0}
                        step={0.05}
                        format={{ style: "percent" }}
                        disabled={properties.disabled}
                        value={scaled().amount}
                        onValueChange={(next) => give({ kind: scaled().kind, amount: next })}
                    >
                        <NumberFieldPrefix>
                            <Icon icon="percent" />
                        </NumberFieldPrefix>
                        <NumberFieldInput />
                    </NumberInput>
                )}
            </Show>
        </ValueSet>
    );
}

/** Render the input of filters: an input for each, applied in order. */
export function FilterStackInput(properties: InputProperties<Filter[]>): JSX.Element {
    // read the filters, none where none are given
    const locale = useLocale();
    const filters = (): readonly Filter[] => properties.value ?? [];
    const write = (next: readonly Filter[]): void => properties.onValueChange([...next]);

    return (
        <ValueSet label={properties.label} aria-label={properties["aria-label"]}>
            <ValueSetActions>
                <Button
                    variant="ghost"
                    size="sm"
                    isIconOnly
                    aria-label={locale().render(t.context("action")`Add filter`)}
                    disabled={properties.disabled}
                    onClick={() => write([...filters(), Filter.of("blur")])}
                >
                    <Icon icon="plus" />
                </Button>
            </ValueSetActions>
            {/* Filters in order */}
            <ValueStack
                items={filters()}
                label={(index) => locale().render(t.context("label")`Filter ${index + 1}`)}
                disabled={properties.disabled}
                onValueChange={write}
            >
                {(filter, index) => (
                    <FilterInput
                        mixed={properties.mixed}
                        aria-label={locale().render(t.context("label")`Filter ${index + 1}`)}
                        disabled={properties.disabled}
                        value={filter()}
                        onValueChange={(changed) => write(filters().with(index, changed))}
                    />
                )}
            </ValueStack>
        </ValueSet>
    );
}
