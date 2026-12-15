import { useFieldState } from "../field/state.ts";
import {
    Popover,
    PopoverContent,
    PopoverTrigger,
    PopoverHeader,
    PopoverTitle,
    PopoverClose,
} from "../popover/index.ts";
import { Icon } from "../icon/index.ts";
import { Button } from "../button/index.ts";
import { t } from "@destack/locale";
import { present, type schema } from "@destack/schema";
import {
    type Bindable,
    BLEND_MODES,
    BlendMode,
    type Fill,
    Gradient,
    Paint,
    PAINT_KINDS,
} from "@destack/style";
import * as style from "@destack/style";
import { size, space } from "@destack/theme/tokens.stylex";
import { For, type JSX, Show, useLocale } from "@destack/view";
import { ColorInput } from "./color.tsx";
import { Select, SelectItem } from "../select/index.ts";
import { GradientPicker, PaintPicker, PaintSwatch } from "../paint-picker/index.ts";
import { ValueSet, ValueSetActions, ValueStack, valueStyles } from "./group.tsx";
import type { InputProperties } from "./input.tsx";

/** The layer a stack adds on top, black as design tools add one. */
const NEW_LAYER: Fill = { paint: Paint.black, blend: "normal", isVisible: true };

/** The styles of the inputs of paints. */
const styles = style.create({
    picker: {
        width: `calc(8 * ${size[3]})`,
    },
    stack: {
        display: "flex",
        flexDirection: "column",
        gap: space[1],
    },
});

/** Render the input of a paint: its swatch and kind, which open a picker. */
export function PaintInput(properties: InputProperties<Paint>): JSX.Element {
    // read the paint, none while it is not one
    const field = useFieldState();
    const locale = useLocale();

    return (
        <Popover>
            <PopoverTrigger
                render={(attributes) => (
                    <Button
                        {...attributes}
                        variant="outline"
                        id={field?.id ?? attributes.id}
                        aria-label={properties["aria-label"]}
                        aria-describedby={
                            properties["aria-describedby"] ??
                            field?.attributes()["aria-describedby"]
                        }
                        disabled={properties.disabled}
                        xstyle={valueStyles.summary}
                    >
                        <>
                            <PaintSwatch paint={properties.value} />
                            <Show when={properties.value}>
                                {(shown) => <>{locale().render(PAINT_KINDS[shown().kind].title)}</>}
                            </Show>
                        </>
                    </Button>
                )}
            />
            <PopoverContent side="left" align="start" xstyle={styles.picker}>
                <PopoverHeader>
                    <PopoverTitle>{properties["aria-label"]}</PopoverTitle>
                    <PopoverClose />
                </PopoverHeader>
                <PaintPicker
                    value={properties.value}
                    onValueChange={(next) => properties.onValueChange(next)}
                />
            </PopoverContent>
        </Popover>
    );
}

/** Render the input of a gradient: its swatch, which opens a picker. */
export function GradientInput(
    properties: InputProperties<schema.Infer<typeof Gradient.schema>>,
): JSX.Element {
    // read the gradient, none while it is not one, and paint its swatch with it
    const field = useFieldState();
    const paint = (): Paint | undefined => {
        const value = properties.value;

        return value === undefined ? undefined : { kind: "gradient", gradient: value };
    };

    return (
        <Popover>
            <PopoverTrigger
                render={(attributes) => (
                    <Button
                        {...attributes}
                        variant="outline"
                        id={field?.id ?? attributes.id}
                        aria-label={properties["aria-label"]}
                        aria-describedby={
                            properties["aria-describedby"] ??
                            field?.attributes()["aria-describedby"]
                        }
                        disabled={properties.disabled}
                        xstyle={valueStyles.summary}
                    >
                        <PaintSwatch paint={paint()} />
                    </Button>
                )}
            />
            <PopoverContent side="left" align="start" xstyle={styles.picker}>
                <PopoverHeader>
                    <PopoverTitle>{properties["aria-label"]}</PopoverTitle>
                    <PopoverClose />
                </PopoverHeader>
                <GradientPicker
                    value={properties.value}
                    onValueChange={(next) => properties.onValueChange(next)}
                />
            </PopoverContent>
        </Popover>
    );
}

/** Render a box's fill: its layers top first, each reordered, picked, blended or hidden. */
export function FillStackInput(properties: InputProperties<Fill[]>): JSX.Element {
    // read the stack, and write it back changed
    const locale = useLocale();
    const stack = (): readonly Fill[] => properties.value ?? [];
    const write = (next: readonly Fill[]): void => properties.onValueChange([...next]);
    const update = (index: number, change: Partial<Fill>): void => {
        const fill = present(stack()[index], "the changed layer");
        write(stack().with(index, { ...fill, ...change }));
    };
    const isDisabled = (): boolean => properties.disabled === true;

    return (
        <ValueSet
            label={properties.label}
            aria-label={properties["aria-label"]}
            aria-describedby={properties["aria-describedby"]}
            xstyle={styles.stack}
        >
            <ValueSetActions>
                <Button
                    variant="ghost"
                    size="sm"
                    isIconOnly
                    aria-label={locale().render(t.context("action")`Add layer`)}
                    disabled={isDisabled()}
                    onClick={() => write([NEW_LAYER, ...stack()])}
                >
                    <Icon icon="plus" />
                </Button>
            </ValueSetActions>
            {/* Layers, top first */}
            <ValueStack
                items={stack()}
                label={(index) => locale().render(t.context("label")`Layer ${index + 1}`)}
                isVisible={(fill) => fill.isVisible}
                onVisibleChange={(index, isVisible) => update(index, { isVisible })}
                disabled={isDisabled()}
                onValueChange={write}
            >
                {(fill, index) => {
                    const label = () => locale().render(t.context("label")`Layer ${index + 1}`);

                    return (
                        /* A color as a color row, else the paint in a popover */
                        <Show
                            when={solidOf(fill().paint)}
                            fallback={
                                <Popover>
                                    <PopoverTrigger
                                        render={(attributes) => (
                                            <Button
                                                {...attributes}
                                                variant="ghost"
                                                aria-label={label()}
                                                disabled={isDisabled()}
                                                xstyle={valueStyles.summary}
                                            >
                                                <>
                                                    <PaintSwatch paint={fill().paint} />
                                                    {locale().render(
                                                        PAINT_KINDS[fill().paint.kind].title,
                                                    )}
                                                </>
                                            </Button>
                                        )}
                                    />
                                    <PopoverContent
                                        side="left"
                                        align="start"
                                        xstyle={styles.picker}
                                    >
                                        <PopoverHeader>
                                            <PopoverTitle>{label()}</PopoverTitle>
                                            <PopoverClose />
                                        </PopoverHeader>
                                        <FillPicker
                                            fill={fill()}
                                            disabled={isDisabled()}
                                            onFillChange={(change) => update(index, change)}
                                        />
                                    </PopoverContent>
                                </Popover>
                            }
                        >
                            {(color) => (
                                <ColorInput
                                    mixed={properties.mixed}
                                    aria-label={label()}
                                    disabled={isDisabled()}
                                    value={color()}
                                    onValueChange={(next) =>
                                        update(index, { paint: { kind: "solid", color: next } })
                                    }
                                >
                                    <FillPicker
                                        fill={fill()}
                                        disabled={isDisabled()}
                                        onFillChange={(change) => update(index, change)}
                                    />
                                </ColorInput>
                            )}
                        </Show>
                    );
                }}
            </ValueStack>
        </ValueSet>
    );
}

/** Render a layer's paint and blend mode, in a color's custom tab or a paint's popover. */
function FillPicker(properties: {
    /** The layer. */
    readonly fill: Fill;
    /** Whether it takes no input. */
    readonly disabled: boolean;
    /** Handle the paint or blend mode changing. */
    readonly onFillChange: (change: Partial<Fill>) => void;
}): JSX.Element {
    const locale = useLocale();

    return (
        <>
            {/* Paint */}
            <PaintPicker
                value={properties.fill.paint}
                onValueChange={(paint) => properties.onFillChange({ paint })}
            />

            {/* Blend mode */}
            <Select
                aria-label={locale().render(t.context("label")`Blend mode`)}
                disabled={properties.disabled}
                value={properties.fill.blend}
                onValueChange={(key) => properties.onFillChange({ blend: BlendMode.parse(key) })}
            >
                <For each={Object.entries(BLEND_MODES)}>
                    {([key, mode]) => (
                        <SelectItem value={key}>{locale().render(mode.title)}</SelectItem>
                    )}
                </For>
            </Select>
        </>
    );
}

/** Read the color of a solid paint, none for a gradient or an image. */
function solidOf(paint: Paint): Bindable<string> | undefined {
    return paint.kind === "solid" ? paint.color : undefined;
}
