import { type ActionType, Choice, type FieldChoice } from "@destack/object";
import { type JsonValue, schema } from "@destack/schema";
import * as style from "@destack/style";
import { type Accessor, For, type JSX, Show, useContext, useLocale } from "@destack/view";
import { mergeProperties } from "../render/index.ts";
import { ValueMarkContext } from "./state.tsx";
import { color, radius, size, space, stroke, weight } from "@destack/theme/tokens.stylex";
import { surfaces } from "@destack/theme/surface.stylex";
import { surface } from "@destack/theme/surface";
import { swatches } from "@destack/theme/swatch";
import { Icon } from "@destack/ui/icon";
import { type Localization, t } from "@destack/locale";
import { Checkbox, CheckboxGroup } from "../checkbox/index.ts";
import { useFieldSize } from "../field/index.ts";
import { Item, ItemActions, ItemContent, ItemMedia } from "../item/index.ts";
import { Switch } from "../switch/index.ts";
import { Button } from "../button/index.ts";
import { ChoiceIcon } from "../choice-icon/index.ts";
import { Popover, PopoverContent, PopoverTrigger } from "../popover/index.ts";
import { Label } from "../label/index.ts";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../select/index.ts";
import { ToggleGroup, ToggleGroupItem } from "../toggle-group/index.ts";
import { Hint, Tooltip, TooltipContent, TooltipTrigger } from "../tooltip/index.ts";
import { inset } from "../position/inset.stylex.ts";

/** The most choices with icons laid out side by side as segments, past which they go in a menu. */
export const SEGMENTS = 4;

/** The most swatches of 24 pixels that fit one row of a panel. */
const SWATCH_ROW = 6;

/** The styles of a choice's input. */
const styles = style.create({
    control: {
        width: "100%",
    },
    // an option's icon beside its title, in the list and on the button
    option: {
        display: "flex",
        alignItems: "center",
        gap: space[2],
    },
    choices: {
        flexDirection: "row",
        flexWrap: "wrap",
        columnGap: space[4],
    },
    // set swatches side by side
    swatches: {
        display: "flex",
        flexWrap: "wrap",
        gap: space[1],
        paddingBlock: space[1],
    },
    // end a row after as many swatches as a palette has columns
    columns: (columns: number | undefined) => ({
        maxWidth:
            columns === undefined
                ? null
                : `calc(${String(columns)} * (${size[1]} + ${space[1]}) - ${space[1]})`,
    }),
    // draw a choice as a round swatch of its color, ringed while chosen
    swatch: {
        display: "grid",
        placeItems: "center",
        flexShrink: 0,
        width: size[1],
        minWidth: size[1],
        height: size[1],
        padding: 0,
        paddingInline: 0,
        borderRadius: radius.full,
        color: color.mutedForeground,
        boxShadow: {
            default: `inset 0 0 0 ${stroke.border} ${color.border}`,
            ":is([data-pressed])": `0 0 0 ${stroke.ring} ${surfaces.ground}, 0 0 0 calc(2 * ${stroke.ring}) ${color.foreground}`,
        },
    },
    // set the chosen color and its name at the start, as a select sets its value
    chosen: {
        width: "100%",
        justifyContent: "flex-start",
        fontWeight: weight.regular,
    },
    sample: {
        flexShrink: 0,
        width: space[4],
        height: space[4],
        borderRadius: radius[1],
        boxShadow: `inset 0 0 0 ${stroke.border} ${color.border}`,
    },
    // give the palette six swatches with their gaps
    palette: {
        width: "auto",
        [inset.size]: space[3],
    },
    fill: (fill: string) => ({
        backgroundColor: fill,
        forcedColorAdjust: "none",
    }),
});

/** The properties of a value's input: its value, its name, and where changes go. */
export interface InputProperties<Value> {
    /** The value, none while none is given. */
    readonly value: Value | undefined;
    /** Where the values of the objects it edits differ. */
    readonly mixed: Mixed;
    /** Handle the value changing. */
    readonly onValueChange: (value: Value) => void;
    /** Report the value a person points at or focuses, undefined once they leave. */
    readonly onHighlightChange?: ((value: Value | undefined) => void) | undefined;
    /** What a set of parts is called, shown as its legend, none for one control. */
    readonly label?: string | undefined;
    /** What the input is called where no label shows. */
    readonly "aria-label": string | undefined;
    /** The id of the element labelling the input, none where its name or field labels it. */
    readonly "aria-labelledby"?: string | undefined;
    /** The id of the element describing the value, none without one. */
    readonly "aria-describedby"?: string | undefined;
    /** Whether it takes no input. */
    readonly disabled: boolean | undefined;
    /** Whether a person reads the value and does not change it. */
    readonly readonly?: boolean | undefined;
    /** Whether a form needs a value. */
    readonly required?: boolean | undefined;
    /** What a list of choices shows without a value, an invitation to choose by default. */
    readonly placeholder?: string | undefined;
}

/** Where the values of several objects differ: in whole, nowhere, or member by member. */
export type Mixed = boolean | { readonly [member: string]: Mixed };

/** Read the placeholder of an input whose objects' values differ in whole, none otherwise. */
export function mixedOf(mixed: Mixed, locale: Accessor<Localization>): string | undefined {
    return mixed === true ? locale().render(t.context("option")`Mixed`) : undefined;
}

/** Render the input of a choice: swatches for colors, segments for a few, else a list. */
export function ChoiceInput(
    properties: InputProperties<JsonValue | undefined> & {
        /** The choices a person picks from. */
        readonly choices: readonly Choice[];
    },
): JSX.Element {
    // write each choice by its value, none for the empty key
    const valueOf = (key: string | undefined): JsonValue | undefined =>
        properties.choices.find((choice) => keyOf(choice.value) === key)?.value;
    const choose = (key: string | undefined): void => properties.onValueChange(valueOf(key));
    const preview = (key: string | undefined): void =>
        properties.onHighlightChange?.(key === undefined ? undefined : valueOf(key));
    const isIconic = (): boolean => properties.choices.every((choice) => choice.icon !== undefined);
    const isColored = (): boolean =>
        properties.choices.some((choice) => choice.color !== undefined) &&
        properties.choices.every((choice) => choice.color !== undefined || choice.value === null);

    // read the size of the fields around
    const fieldSize = useFieldSize();

    // show swatches for colors, segments for a few icons, and otherwise a select
    return (
        <Show
            when={!isColored()}
            fallback={
                <Show
                    when={fieldSize === "sm"}
                    fallback={<SwatchInput {...properties} choose={choose} preview={preview} />}
                >
                    <SwatchSelect {...properties} choose={choose} preview={preview} />
                </Show>
            }
        >
            <Show
                when={isIconic() && properties.choices.length <= SEGMENTS}
                fallback={<ChoiceSelect {...properties} preview={preview} />}
            >
                {/* Segments, for a few choices side by side */}
                <ToggleGroup
                    variant="segmented"
                    size={fieldSize}
                    aria-label={properties["aria-label"]}
                    aria-describedby={properties["aria-describedby"]}
                    disabled={properties.disabled === true}
                    value={keyOf(properties.value)}
                    {...(properties.required === true
                        ? { disallowEmptySelection: true as const, onValueChange: choose }
                        : { onValueChange: choose })}
                    onHighlightChange={preview}
                >
                    <For each={properties.choices}>
                        {(choice) => {
                            // show the choice's icon, with its title as a tooltip
                            const segment = (
                                attributes: JSX.HTMLAttributes<HTMLButtonElement> = {},
                            ) => (
                                <ToggleGroupItem
                                    {...attributes}
                                    value={keyOf(choice.value)}
                                    aria-label={choice.title}
                                    isIconOnly
                                >
                                    <ChoiceIcon choice={choice} />
                                </ToggleGroupItem>
                            );

                            return (
                                <Tooltip>
                                    <TooltipTrigger render={segment} />
                                    <TooltipContent>{choice.title}</TooltipContent>
                                </Tooltip>
                            );
                        }}
                    </For>
                </ToggleGroup>
            </Show>
        </Show>
    );
}

/** Render the input of an enum's value. */
export function EnumInput<Value extends string>(
    properties: InputProperties<Value> & {
        /** The choices. */
        readonly choices: readonly FieldChoice[];
        /** The schema of the enum. */
        readonly schema: schema.Schema<Value>;
    },
): JSX.Element {
    const locale = useLocale();

    return (
        <ChoiceInput
            {...properties}
            choices={properties.choices.map((each) => Choice.of(each, locale()))}
            onValueChange={(next) => properties.onValueChange(properties.schema.parse(next))}
            onHighlightChange={(next) =>
                properties.onHighlightChange?.(
                    next === undefined ? undefined : properties.schema.parse(next),
                )
            }
        />
    );
}

/** Render a choice among titled values in a select. */
export function ChoiceSelect(
    properties: InputProperties<JsonValue | undefined> & {
        /** The choices. */
        readonly choices: readonly Choice[];
        /** Preview the choice of a key, undefined to stop. */
        readonly preview?: (key: string | undefined) => void;
    },
): JSX.Element {
    // write each choice by its value, none for the empty key
    const locale = useLocale();
    const mark = useContext(ValueMarkContext);
    const choose = (key: string | undefined): void =>
        properties.onValueChange(
            properties.choices.find((choice) => keyOf(choice.value) === key)?.value,
        );

    return (
        <Hint text={mark?.hint}>
            {(attributes) => (
                <Select
                    {...attributes}
                    xstyle={styles.control}
                    size={useFieldSize()}
                    aria-label={properties["aria-label"]}
                    aria-labelledby={properties["aria-labelledby"]}
                    aria-describedby={properties["aria-describedby"]}
                    required={properties.required}
                    disabled={properties.disabled}
                    value={keyOf(properties.value)}
                    placeholder={
                        mixedOf(properties.mixed, locale) ??
                        properties.placeholder ??
                        (properties.required === true
                            ? locale().render(t.context("label")`Choose`)
                            : undefined)
                    }
                    onValueChange={choose}
                    onHighlightChange={properties.preview}
                >
                    <SelectTrigger>
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        {/* None, where a form takes an empty value */}
                        <Show when={properties.required !== true}>
                            <SelectItem value="">
                                {locale().render(t.context("option")`None`)}
                            </SelectItem>
                        </Show>
                        <For each={properties.choices}>
                            {(choice) => (
                                <SelectItem value={keyOf(choice.value)}>
                                    <span {...style.attrs(styles.option)}>
                                        <ChoiceIcon choice={choice} />
                                        {choice.title}
                                    </span>
                                </SelectItem>
                            )}
                        </For>
                    </SelectContent>
                </Select>
            )}
        </Hint>
    );
}

/** Report whether a type is a boolean whose two values have their own titles, such as locked. */
ChoiceInput.isBoolean = (type: ActionType): boolean =>
    type.kind === "choice" && type.choices.every((choice) => typeof choice.value === "boolean");

/** Render a checkbox per choice, and give the checked values in choice order. */
export function ChoicesInput(
    properties: InputProperties<JsonValue | undefined> & {
        /** The choices a person turns on or off. */
        readonly choices: readonly Choice[];
    },
): JSX.Element {
    // give the checked values in choice order
    const keys = (): string[] =>
        schema
            .array(schema.json())
            .safeParse(properties.value)
            .data?.map((each) => keyOf(each)) ?? [];
    const choose = (on: readonly string[]): void =>
        properties.onValueChange(
            properties.choices
                .filter((choice) => on.includes(keyOf(choice.value)))
                .map((choice) => choice.value),
        );

    return (
        <CheckboxGroup
            xstyle={styles.choices}
            aria-label={properties["aria-label"]}
            aria-describedby={properties["aria-describedby"]}
            disabled={properties.disabled === true}
            value={keys()}
            onValueChange={choose}
        >
            <For each={properties.choices}>
                {(choice) => (
                    <Label>
                        <Checkbox value={keyOf(choice.value)} />
                        <Show when={choice.icon}>
                            <ChoiceIcon choice={choice} />
                        </Show>
                        {choice.title}
                    </Label>
                )}
            </For>
        </CheckboxGroup>
    );
}

/** Render a row per choice, with its icon, title and switch. */
export function ChoiceItems(
    properties: InputProperties<JsonValue | undefined> & {
        /** The choices a person turns on or off. */
        readonly choices: readonly Choice[];
    },
): JSX.Element {
    // give the checked values in choice order
    const keys = (): ReadonlySet<string> =>
        new Set(
            schema
                .array(schema.json())
                .safeParse(properties.value)
                .data?.map((each) => keyOf(each)),
        );
    const turn = (key: string, isOn: boolean): void =>
        properties.onValueChange(
            properties.choices
                .filter((choice) => {
                    const own = keyOf(choice.value);

                    return own === key ? isOn : keys().has(own);
                })
                .map((choice) => choice.value),
        );

    return (
        <For each={properties.choices}>
            {(choice) => (
                <Item size="sm">
                    {/* Icon and title */}
                    <Show when={choice.icon}>
                        <ItemMedia>
                            <ChoiceIcon choice={choice} />
                        </ItemMedia>
                    </Show>
                    <ItemContent>{choice.title}</ItemContent>

                    {/* Switch */}
                    <ItemActions>
                        <Switch
                            aria-label={choice.title}
                            disabled={properties.disabled === true}
                            checked={keys().has(keyOf(choice.value))}
                            onCheckedChange={(isOn) => turn(keyOf(choice.value), isOn)}
                        />
                    </ItemActions>
                </Item>
            )}
        </For>
    );
}

/** Render color choices as round swatches, and the null choice as the theme's palette icon. */
function SwatchInput(
    properties: InputProperties<JsonValue | undefined> & {
        /** The choices a person picks from. */
        readonly choices: readonly Choice[];
        /** Choose the choice of a key. */
        readonly choose: (key: string | undefined) => void;
        /** Preview the choice of a key, undefined once the person leaves. */
        readonly preview: (key: string | undefined) => void;
        /** The most swatches in a row, as many as fit by default. */
        readonly columns?: number;
    },
): JSX.Element {
    // balance the rows of a palette
    const columns = () => {
        const { choices, columns: most } = properties;

        return most === undefined
            ? undefined
            : Math.ceil(choices.length / Math.ceil(choices.length / most));
    };

    return (
        <ToggleGroup
            xstyle={[styles.swatches, styles.columns(columns())]}
            aria-label={properties["aria-label"]}
            aria-describedby={properties["aria-describedby"]}
            disabled={properties.disabled === true}
            value={keyOf(properties.value)}
            disallowEmptySelection
            onValueChange={properties.choose}
            onHighlightChange={properties.preview}
        >
            <For each={properties.choices}>
                {(choice) => {
                    // fill a colored choice with its swatch's mark
                    const swatch = choice.color;
                    const button = (attributes: JSX.HTMLAttributes<HTMLButtonElement> = {}) => (
                        <ToggleGroupItem
                            {...attributes}
                            value={keyOf(choice.value)}
                            aria-label={choice.title}
                            xstyle={[
                                styles.swatch,
                                swatch !== undefined && styles.fill(swatches[swatch].mark),
                            ]}
                        >
                            <Show when={swatch === undefined}>
                                <Icon icon="palette" />
                            </Show>
                        </ToggleGroupItem>
                    );

                    return (
                        <Tooltip>
                            <TooltipTrigger render={button} />
                            <TooltipContent>{choice.title}</TooltipContent>
                        </Tooltip>
                    );
                }}
            </For>
        </ToggleGroup>
    );
}

/** Render the chosen color as a button, which opens every swatch, for a dense panel. */
function SwatchSelect(properties: Parameters<typeof SwatchInput>[0]): JSX.Element {
    // find the chosen color
    const locale = useLocale();
    const mark = useContext(ValueMarkContext);
    const chosen = (): Choice | undefined =>
        properties.choices.find((choice) => keyOf(choice.value) === keyOf(properties.value));

    return (
        <Popover>
            <PopoverTrigger
                render={(attributes) => (
                    <Hint text={mark?.hint}>
                        {(hint) => (
                            <Button
                                {...mergeProperties(attributes, hint)}
                                variant="ghost"
                                size="sm"
                                aria-label={properties["aria-label"]}
                                disabled={properties.disabled}
                                xstyle={[surface.track, styles.chosen]}
                            >
                                <Show
                                    when={chosen()}
                                    fallback={
                                        mixedOf(properties.mixed, locale) ??
                                        properties["aria-label"]
                                    }
                                >
                                    {(choice) => (
                                        <>
                                            <span
                                                {...style.attrs(
                                                    styles.sample,
                                                    choice().color !== undefined &&
                                                        styles.fill(
                                                            swatches[choice().color ?? "gray"].mark,
                                                        ),
                                                )}
                                            />
                                            {choice().title}
                                        </>
                                    )}
                                </Show>
                            </Button>
                        )}
                    </Hint>
                )}
            />
            <PopoverContent align="start" xstyle={styles.palette}>
                <SwatchInput {...properties} columns={SWATCH_ROW} />
            </PopoverContent>
        </Popover>
    );
}

/** Write a value as the key of its option, empty for none. */
export function keyOf(value: JsonValue | undefined): string {
    return value === undefined ? "" : JSON.stringify(value);
}
