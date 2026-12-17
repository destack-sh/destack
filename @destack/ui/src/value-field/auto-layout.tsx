import { Button } from "../button/index.ts";
import { Choice } from "@destack/object";
import { t } from "@destack/locale";
import {
    BoxSides,
    Dimension,
    AutoLayout,
    AUTO_LAYOUT_DIRECTIONS,
    AutoLayoutDirection,
} from "@destack/style";
import { present } from "@destack/schema";
import * as style from "@destack/style";
import { type JSX, Show, useLocale } from "@destack/view";
import { type Alignment, AlignmentField } from "../alignment-field/index.ts";
import {
    DropdownMenu,
    DropdownMenuCheckboxItem,
    DropdownMenuContent,
    DropdownMenuTrigger,
} from "../dropdown-menu/index.ts";
import { FieldGroup } from "../field/field.tsx";
import { Icon } from "../icon/index.ts";
import { ValueNone, ValueSet, ValueSetActions, valueStyles, choices } from "./group.tsx";
import { type InputProperties, ChoiceInput } from "./input.tsx";
import { DimensionInput } from "./dimension.tsx";
import { BoxSidesInput } from "./box.tsx";
import { NumberFieldInput, NumberFieldPrefix } from "../number-field/index.ts";

/** The choices of the value's parts. */
const CHOICES = {
    direction: choices(AutoLayoutDirection.options, AUTO_LAYOUT_DIRECTIONS, {
        row: "arrow-right",
        column: "arrow-down",
    }),
};

/** The layout a person adds, children side by side from the start. */
const NEW_LAYOUT: AutoLayout = {
    direction: "row",
    gap: Dimension.zero,
    align: "start",
    justify: "start",
    isWrapping: false,
    padding: BoxSides.initial,
};

/** Render the input of a layout: its direction, gap, alignment, wrapping and padding. */
export function AutoLayoutInput(properties: InputProperties<AutoLayout>): JSX.Element {
    // read the layout, children side by side where none is given
    const locale = useLocale();
    const change = (next: Partial<AutoLayout>): void =>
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
                    onAdd={() => properties.onValueChange(NEW_LAYOUT)}
                />
            }
        >
            {(current) => (
                <ValueSet label={properties.label} aria-label={properties["aria-label"]}>
                    <ValueSetActions>
                        <DropdownMenu>
                            <DropdownMenuTrigger
                                render={(attributes) => (
                                    <Button
                                        {...attributes}
                                        variant="ghost"
                                        size="sm"
                                        isIconOnly
                                        aria-label={locale().render(
                                            t.context("label")`Layout settings`,
                                        )}
                                        disabled={properties.disabled}
                                    >
                                        <Icon icon="sliders-horizontal" />
                                    </Button>
                                )}
                            />
                            <DropdownMenuContent align="end">
                                <DropdownMenuCheckboxItem
                                    checked={current().isWrapping}
                                    onCheckedChange={(isWrapping) => change({ isWrapping })}
                                >
                                    {locale().render(t.context("label")`Wrap`)}
                                </DropdownMenuCheckboxItem>
                                <DropdownMenuCheckboxItem
                                    checked={current().justify === "space-between"}
                                    onCheckedChange={(isSpaced) =>
                                        change({ justify: isSpaced ? "space-between" : "start" })
                                    }
                                >
                                    {locale().render(t.context("label")`Space between`)}
                                </DropdownMenuCheckboxItem>
                                <DropdownMenuCheckboxItem
                                    checked={current().align === "stretch"}
                                    onCheckedChange={(isStretched) =>
                                        change({ align: isStretched ? "stretch" : "start" })
                                    }
                                >
                                    {locale().render(t.context("label")`Stretch`)}
                                </DropdownMenuCheckboxItem>
                            </DropdownMenuContent>
                        </DropdownMenu>
                    </ValueSetActions>
                    {/* Direction and gap beside the alignment grid */}
                    <FieldGroup columns={2}>
                        <div {...style.attrs(valueStyles.group)}>
                            <ChoiceInput
                                mixed={properties.mixed}
                                aria-label={locale().render(t.context("label")`Direction`)}
                                required
                                disabled={properties.disabled}
                                choices={CHOICES.direction.map((each) => Choice.of(each, locale()))}
                                value={current().direction}
                                onValueChange={(next) =>
                                    change({ direction: AutoLayoutDirection.parse(next) })
                                }
                            />
                            <DimensionInput
                                mixed={properties.mixed}
                                aria-label={locale().render(t.context("label")`Gap`)}
                                disabled={properties.disabled === true}
                                value={current().gap}
                                onValueChange={(gap) => change({ gap })}
                            >
                                <NumberFieldPrefix>
                                    <Icon icon="arrows-to-axis-dashed-vertical" />
                                </NumberFieldPrefix>
                                <NumberFieldInput />
                            </DimensionInput>
                        </div>
                        <AlignmentField
                            aria-label={locale().render(t.context("label")`Alignment`)}
                            disabled={properties.disabled}
                            value={placeOf(current())}
                            onValueChange={(place) =>
                                change(alignmentOf(current().direction, place))
                            }
                        />
                    </FieldGroup>

                    {/* Padding, a set of its own */}
                    <BoxSidesInput
                        mixed={properties.mixed}
                        label={locale().render(t.context("label")`Padding`)}
                        aria-label={undefined}
                        disabled={properties.disabled}
                        value={current().padding}
                        onValueChange={(padding) => change({ padding })}
                    />
                </ValueSet>
            )}
        </Show>
    );
}

/** Read a layout's place on the alignment grid, none while it spaces or stretches its children. */
function placeOf(layout: AutoLayout): Alignment | undefined {
    // read along the direction as across for a row, and as down for a column
    const { align, justify } = layout;
    if (align === "stretch" || justify === "space-between") {
        return undefined;
    }

    return layout.direction === "row" ? { x: justify, y: align } : { x: align, y: justify };
}

/** Read the alignment and justification a place on the grid gives a layout of a direction. */
function alignmentOf(
    direction: AutoLayoutDirection,
    place: Alignment,
): Pick<AutoLayout, "align" | "justify"> {
    return direction === "row"
        ? { align: place.y, justify: place.x }
        : { align: place.x, justify: place.y };
}
