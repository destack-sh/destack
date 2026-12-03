import { type Message, t } from "@destack/locale";
import { field } from "@destack/object";
import {
    type Bindable,
    BoxPoint,
    Gradient,
    GRADIENT_SHAPES,
    GRADIENT_SPACES,
    type GradientHue,
    type GradientJson,
    GradientShape,
    GradientShapeKind,
    GradientSpace,
    IMAGE_FITS,
    ImageFit,
    Paint,
    PAINT_KINDS,
    PaintKind,
    type PaintLayer,
    Reference,
    type Resolve,
} from "@destack/style";
import * as style from "@destack/style";
import { present, schema } from "@destack/schema";
import { state } from "@destack/theme/state";
import { color, radius, space, stroke } from "@destack/theme/tokens.stylex";
import {
    createControllableSignal,
    createSignal,
    For,
    type JSX,
    omit,
    onSettled,
    Show,
    untrack,
    useLocale,
} from "@destack/view";
import {
    type ComponentProperties,
    defineComponent,
    type RenderProperties,
} from "@destack/view/declare";
import minusIcon from "@destack/icon/phosphor/minus";
import { Button } from "../button/index.ts";
import {
    ColorArea,
    ColorEyeDropper,
    ColorField,
    ColorPicker,
    ColorSlider,
    checkers,
} from "../color-picker/index.ts";
import { Icon } from "../icon/index.ts";
import { Input } from "../input/index.ts";
import { NumberField } from "../number-field/index.ts";
import { type ElementProperties, renderElement } from "../render/index.ts";
import { Select, SelectItem } from "../select/index.ts";
import { ToggleGroup, ToggleGroupItem } from "../toggle-group/index.ts";
import { TokenProbe } from "../value-field/probe.ts";

/** The share of the strip an arrow key moves a stop by. */
const STEP = 0.01;

/** The gradient a picker starts at: black, fading out to the right. */
const BLACK_FADE = Gradient.between("#000000", "#00000000").toJson();

/** The share of the strip Shift with an arrow moves a stop by. */
const LARGE_STEP = 0.1;

/** How a percent reads in a field, such as a stop's position or a center. */
const PERCENT = { style: "percent", maximumFractionDigits: 0 } as const;

/** The ways a gradient mixes its stops, as CSS's interpolation writes them. */
const MIXES = {
    oklab: { title: GRADIENT_SPACES.oklab.title, space: "oklab", hue: "shorter" },
    oklch: { title: GRADIENT_SPACES.oklch.title, space: "oklch", hue: "shorter" },
    "oklch-longer": {
        title: t.context("option")`OKLCH, longer hue`,
        space: "oklch",
        hue: "longer",
    },
    srgb: { title: GRADIENT_SPACES.srgb.title, space: "srgb", hue: "shorter" },
} satisfies Record<
    string,
    { readonly title: Message; readonly space: GradientSpace; readonly hue: GradientHue }
>;

/** A way a gradient mixes its stops. */
const MixKey = schema.enum(["oklab", "oklch", "oklch-longer", "srgb"]);

/** How an angle reads in a field. */
const DEGREES = {
    style: "unit",
    unit: "degree",
    unitDisplay: "narrow",
    maximumFractionDigits: 0,
} as const;

/** The properties people change in a picker's controls and inspector. */
const PICKER_PROPERTIES = {
    disabled: field
        .boolean()
        .labeled(t.context("label")`Disabled`)
        .described(t`Refuses every part, so the value cannot change now.`)
        .optional(),
};

/** The properties people change in a paint swatch's controls and inspector. */
const PAINT_SWATCH_PROPERTIES = {
    paint: field
        .json(Paint)
        .labeled(t.context("label")`Paint`)
        .described(t`The color, gradient or image it shows.`)
        .optional(),
};

/** The styles of a paint picker and its parts. */
const styles = style.create({
    picker: {
        display: "flex",
        flexDirection: "column",
        gap: space[3],
    },
    row: {
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: space[2],
    },
    // the line the stops move along, half a stop in from each end so the end stops stay on the strip
    track: {
        position: "absolute",
        insetBlock: 0,
        insetInline: `calc(${space[3]} / 2)`,
    },
    // a control taking the room its line leaves
    grow: {
        flexGrow: 1,
        width: "100%",
        minWidth: 0,
    },
    // a control filling the rest of its labeled line, where nothing follows it
    rest: {
        gridColumn: "2 / -1",
    },
    // a row of controls as wide as the picker, the first growing
    shape: {
        display: "flex",
        alignItems: "center",
        gap: space[2],
    },
    // a color picker as wide as the paint picker, rather than a popover of its own
    full: {
        width: "100%",
    },
    // a labeled line of controls, its label as wide as every other's
    line: {
        display: "grid",
        gridTemplateColumns: "3rem minmax(0, 1fr) auto",
        alignItems: "center",
        gap: space[2],
    },
    label: {
        color: color.mutedForeground,
    },
    // the eyedropper beside the hue and opacity it sits by in design tools
    sliders: {
        display: "grid",
        gridTemplateColumns: "auto minmax(0, 1fr)",
        alignItems: "center",
        gap: space[2],
    },
    stack: {
        display: "flex",
        flexDirection: "column",
        gap: space[2],
    },
    // the color as text, its opacity apart as a number, as design tools write it
    color: {
        display: "grid",
        gridTemplateColumns: "minmax(0, 1fr) 5rem",
        gap: space[2],
    },
    strip: {
        position: "relative",
        height: space[5],
        borderRadius: radius[2],
        boxShadow: `inset 0 0 0 ${stroke.border} ${color.border}`,
        cursor: "copy",
        touchAction: "none",
    },
    fill: (backgroundImage: string) => ({
        position: "absolute",
        inset: 0,
        borderRadius: "inherit",
        backgroundImage,
    }),
    stop: (position: string, background: string) => ({
        position: "absolute",
        insetBlock: `calc(-1 * ${space[1]})`,
        insetInlineStart: position,
        width: space[3],
        translate: "-50% 0",
        borderRadius: radius[1],
        background,
        boxShadow: `0 0 0 ${stroke.ring} ${color.background}, 0 0 0 calc(${stroke.ring} * 2) ${color.border}`,
        cursor: "grab",
    }),
    selected: {
        boxShadow: `0 0 0 ${stroke.ring} ${color.background}, 0 0 0 calc(${stroke.ring} * 2) ${color.ring}`,
        zIndex: 1,
    },
    swatch: {
        display: "inline-block",
        flexShrink: 0,
        width: space[5],
        height: space[5],
        borderRadius: radius[1],
        boxShadow: `inset 0 0 0 ${stroke.border} ${color.border}`,
        overflow: "hidden",
    },
    swatchFill: (layer: PaintLayer) => ({
        display: "block",
        width: "100%",
        height: "100%",
        backgroundImage: layer.image,
        backgroundSize: layer.size,
        backgroundPosition: layer.position,
        backgroundRepeat: layer.repeat,
    }),
    number: {
        flexShrink: 0,
        width: "6rem",
    },
});

/** The properties of a picker of one value, the native element's attributes included. */
type PickerAttributes<Value> = Omit<
    JSX.HTMLAttributes<HTMLDivElement>,
    "class" | "children" | "onChange"
> &
    ElementProperties & {
        /** The value, which makes it controlled. */
        readonly value?: Value | undefined;
        /** The value at first while uncontrolled. */
        readonly defaultValue?: Value;
        /** Handle each change of the value, as a stop is dragged. */
        readonly onValueChange?: (value: Value) => void;
    };

/** The properties of a gradient picker besides its declared ones: its gradient. */
export type GradientPickerAttributes = PickerAttributes<GradientJson>;

/** The properties of a paint picker besides its declared ones: its paint. */
export type PaintPickerAttributes = PickerAttributes<Paint>;

/** The properties of a paint swatch besides its declared ones: its native attributes. */
export type PaintSwatchAttributes = Omit<JSX.HTMLAttributes<HTMLSpanElement>, "class"> &
    ElementProperties;

/** Render a paint, over squares that show through where it is see-through. */
export const PaintSwatch = defineComponent({
    name: "paintSwatch",
    properties: PAINT_SWATCH_PROPERTIES,
    render(
        properties: RenderProperties<PaintSwatchAttributes, typeof PAINT_SWATCH_PROPERTIES>,
    ): JSX.Element {
        // show the paint's layer, nothing without one
        const locale = useLocale();
        const rest = omit(properties, "paint");

        return renderElement("span", "paint-swatch", rest, [checkers.backdrop, styles.swatch], {
            role: "img" as const,
            get "aria-label"() {
                const { paint } = properties;

                return locale.render(
                    paint === undefined ? t.context("label")`Paint` : PAINT_KINDS[paint.kind].title,
                );
            },
            get children() {
                return (
                    <Show when={properties.paint}>
                        {(paint) => (
                            <span {...style.attrs(styles.swatchFill(Paint.layer(paint())))} />
                        )}
                    </Show>
                );
            },
        });
    },
});

/** The properties of a paint swatch, its paint included. */
export type PaintSwatchProperties = ComponentProperties<typeof PaintSwatch>;

/** Render a gradient's shape, its stops on a strip, the selected stop's color, and its blend. */
export const GradientPicker = defineComponent({
    name: "gradientPicker",
    properties: PICKER_PROPERTIES,
    render(
        properties: RenderProperties<GradientPickerAttributes, typeof PICKER_PROPERTIES>,
    ): JSX.Element {
        // follow the controlled gradient or the picker's own
        const [value, setValue] = createControllableSignal<GradientJson>({
            isControlled: () => "value" in properties,
            value: () => properties.value ?? BLACK_FADE,
            defaultValue: untrack(() => properties.defaultValue) ?? BLACK_FADE,
            onChange: (next) => properties.onValueChange?.(next),
        });
        const rest = omit(properties, "value", "defaultValue", "onValueChange", "disabled");

        // read what a token draws here once on the page, for the stops bound to one
        let root: HTMLElement | undefined;
        const resolve: Resolve = (reference) =>
            new TokenProbe(present(root, "a gradient picker's element")).color(reference);
        const [isSettled, setSettled] = createSignal(false);
        onSettled(() => void setSettled(true));

        return renderElement("div", "gradient-picker", rest, styles.picker, {
            role: "group" as const,
            ref: (element: HTMLElement) => (root = element),
            get "aria-disabled"() {
                return properties.disabled === true ? "true" : undefined;
            },
            get children() {
                return (
                    <Show when={isSettled()}>
                        <GradientParts
                            value={value()}
                            resolve={resolve}
                            disabled={properties.disabled === true}
                            onValueChange={setValue}
                        />
                    </Show>
                );
            },
        });
    },
});

/** The properties of a gradient picker, its gradient included. */
export type GradientPickerProperties = ComponentProperties<typeof GradientPicker>;

/** Render a paint's kind, then its color, gradient or image. */
export const PaintPicker = defineComponent({
    name: "paintPicker",
    properties: PICKER_PROPERTIES,
    render(
        properties: RenderProperties<PaintPickerAttributes, typeof PICKER_PROPERTIES>,
    ): JSX.Element {
        // follow the controlled paint or the picker's own, and the kind shown
        const locale = useLocale();
        const [value, setValue] = createControllableSignal<Paint>({
            isControlled: () => "value" in properties,
            value: () => properties.value ?? Paint.black,
            defaultValue: untrack(() => properties.defaultValue) ?? Paint.black,
            onChange: (next) => properties.onValueChange?.(next),
        });
        const [pending, setPending] = createSignal<PaintKind | undefined>(undefined);
        const shown = (): PaintKind => pending() ?? value().kind;
        const isDisabled = (): boolean => properties.disabled === true;
        const rest = omit(properties, "value", "defaultValue", "onValueChange", "disabled");
        let root: HTMLElement | undefined;

        // read the paint by its kind
        const solid = () => {
            const paint = value();

            return paint.kind === "solid" ? paint : undefined;
        };
        const gradient = () => {
            const paint = value();

            return paint.kind === "gradient" ? paint : undefined;
        };

        // turn the paint into another kind, an image waiting for its address
        const choose = (kind: PaintKind): void => {
            setPending(kind === "image" && value().kind !== "image" ? "image" : undefined);
            if (kind === "solid" && solid() === undefined) {
                setValue({ kind: "solid", color: Paint.color(value()) });
            } else if (kind === "gradient" && gradient() === undefined) {
                setValue({ kind: "gradient", gradient: Paint.gradient(value(), resolve) });
            }
        };
        const give = (paint: Paint): void => {
            setPending(undefined);
            setValue(paint);
        };

        // read what a token draws here once on the page, showing a bound color as drawn
        const resolve: Resolve = (reference) =>
            new TokenProbe(present(root, "a paint picker's element")).color(reference);
        const [isSettled, setSettled] = createSignal(false);
        onSettled(() => void setSettled(true));

        return renderElement("div", "paint-picker", rest, styles.picker, {
            role: "group" as const,
            ref: (element: HTMLElement) => (root = element),
            get "aria-disabled"() {
                return isDisabled() ? "true" : undefined;
            },
            get children() {
                return (
                    <Show when={isSettled()}>
                        {/* Kind */}
                        <ToggleGroup
                            variant="segmented"
                            size="sm"
                            aria-label={locale.render(t.context("label")`Kind`)}
                            disabled={isDisabled()}
                            disallowEmptySelection
                            value={shown()}
                            onValueChange={(key) => {
                                const kind = PaintKind.safeParse(key).data;
                                if (kind !== undefined) {
                                    choose(kind);
                                }
                            }}
                        >
                            <For each={Object.entries(PAINT_KINDS)}>
                                {([key, kind]) => (
                                    <ToggleGroupItem value={key}>
                                        {locale.render(kind.title)}
                                    </ToggleGroupItem>
                                )}
                            </For>
                        </ToggleGroup>

                        {/* Color */}
                        <Show when={shown() === "solid" ? solid() : undefined}>
                            {(paint) => (
                                <ColorPicker
                                    xstyle={styles.full}
                                    value={drawn(paint().color, resolve)}
                                    disabled={isDisabled()}
                                    onValueChange={(next) =>
                                        setValue({ kind: "solid", color: next })
                                    }
                                >
                                    <ColorControls />
                                </ColorPicker>
                            )}
                        </Show>

                        {/* Gradient */}
                        <Show when={shown() === "gradient" ? gradient() : undefined}>
                            {(paint) => (
                                <GradientParts
                                    value={paint().gradient}
                                    resolve={resolve}
                                    disabled={isDisabled()}
                                    onValueChange={(next) =>
                                        setValue({ kind: "gradient", gradient: next })
                                    }
                                />
                            )}
                        </Show>

                        {/* Image */}
                        <Show when={shown() === "image"}>
                            <ImageParts
                                value={value()}
                                disabled={isDisabled()}
                                onValueChange={give}
                            />
                        </Show>
                    </Show>
                );
            },
        });
    },
});

/** The properties of a paint picker, its paint included. */
export type PaintPickerProperties = ComponentProperties<typeof PaintPicker>;

/** Render a gradient's shape, its strip of stops, the selected stop and its blend. */
function GradientParts(properties: {
    /** The gradient. */
    readonly value: GradientJson;
    /** Read what a token draws where the gradient shows. */
    readonly resolve: Resolve;
    /** Whether it takes no input. */
    readonly disabled: boolean;
    /** Handle each change of the gradient. */
    readonly onValueChange: (value: GradientJson) => void;
}): JSX.Element {
    // read the gradient, and keep the stop selected
    const locale = useLocale();
    const gradient = (): Gradient => new Gradient(properties.value);
    const [selected, setSelected] = createSignal(0);
    const change = (next: Gradient): void => properties.onValueChange(next.toJson());
    const reshape = (shape: GradientShape): void => change(gradient().reshape(shape));
    const shape = (): GradientShape => properties.value.shape;

    // remove a stop and select its neighbour
    const remove = (index: number): void => {
        change(gradient().remove(index));
        setSelected(Math.max(index - 1, 0));
    };

    return (
        <>
            {/* Shape, with its angle and center */}
            <div {...style.attrs(styles.shape)}>
                <ToggleGroup
                    variant="segmented"
                    size="sm"
                    xstyle={styles.grow}
                    aria-label={locale.render(t.context("label")`Shape`)}
                    disabled={properties.disabled}
                    disallowEmptySelection
                    value={shape().kind}
                    onValueChange={(key) => {
                        const kind = GradientShapeKind.safeParse(key).data;
                        if (kind !== undefined) {
                            change(gradient().to(kind));
                        }
                    }}
                >
                    <For each={Object.entries(GRADIENT_SHAPES)}>
                        {([key, choice]) => (
                            <ToggleGroupItem value={key}>
                                {locale.render(choice.title)}
                            </ToggleGroupItem>
                        )}
                    </For>
                </ToggleGroup>
                <ShapeFields
                    shape={shape()}
                    disabled={properties.disabled}
                    onShapeChange={reshape}
                />
            </div>

            {/* Space it mixes in, as CSS's "in oklch longer hue" heads a gradient */}
            <div {...style.attrs(styles.line)}>
                <span {...style.attrs(styles.label)}>{locale.render(t.context("label")`Mix`)}</span>
                <Select
                    xstyle={[styles.grow, styles.rest]}
                    aria-label={locale.render(t.context("label")`Mix`)}
                    disabled={properties.disabled}
                    value={mixOf(gradient())}
                    onValueChange={(key) => {
                        const mix = MIXES[MixKey.parse(key)];
                        change(gradient().blend(mix.space, mix.hue));
                    }}
                >
                    <For each={Object.entries(MIXES)}>
                        {([key, mix]) => (
                            <SelectItem value={key}>{locale.render(mix.title)}</SelectItem>
                        )}
                    </For>
                </Select>
            </div>

            {/* Strip of stops */}
            <GradientStrip
                gradient={gradient()}
                selected={selected()}
                disabled={properties.disabled}
                onSelect={setSelected}
                onChange={change}
                onRemove={remove}
            />

            {/* Selected stop's place, and a button removing it */}
            <Show when={gradient().stops[selected()]}>
                {(stop) => (
                    <div {...style.attrs(styles.line)}>
                        <span {...style.attrs(styles.label)}>
                            {locale.render(t.context("label")`Stop`)}
                        </span>
                        <NumberField
                            aria-label={locale.render(t.context("label")`Position`)}
                            value={stop().position}
                            min={0}
                            max={1}
                            step={STEP}
                            format={PERCENT}
                            disabled={properties.disabled}
                            onValueChange={(next) =>
                                next !== undefined && change(gradient().move(selected(), next))
                            }
                        />
                        <Button
                            variant="ghost"
                            size="sm"
                            isIconOnly
                            aria-label={locale.render(t.context("action")`Remove stop`)}
                            disabled={properties.disabled || gradient().stops.length <= 2}
                            onClick={() => remove(selected())}
                        >
                            <Icon icon={minusIcon} />
                        </Button>
                    </div>
                )}
            </Show>

            {/* Selected stop's color */}
            <Show when={gradient().stops[selected()]}>
                {(stop) => (
                    <ColorPicker
                        xstyle={styles.full}
                        value={drawn(stop().color, properties.resolve)}
                        disabled={properties.disabled}
                        onValueChange={(next) => change(gradient().recolor(selected(), next))}
                    >
                        <ColorControls />
                    </ColorPicker>
                )}
            </Show>
        </>
    );
}

/** Render a shape's angle, and its center where it has one. */
function ShapeFields(properties: {
    /** The shape. */
    readonly shape: GradientShape;
    /** Whether it takes no input. */
    readonly disabled: boolean;
    /** Handle the shape changing. */
    readonly onShapeChange: (shape: GradientShape) => void;
}): JSX.Element {
    // read the shape's angle and center, where it has them
    const locale = useLocale();
    const angled = () => {
        const { shape } = properties;

        return shape.kind === "radial" ? undefined : shape;
    };
    const centered = () => {
        const { shape } = properties;

        return shape.kind === "linear" ? undefined : shape;
    };

    return (
        <>
            {/* Angle of a linear or conic gradient */}
            <Show when={angled()}>
                {(shape) => (
                    <NumberField
                        aria-label={locale.render(t.context("label")`Angle`)}
                        xstyle={styles.number}
                        value={shape().angle}
                        min={0}
                        max={360}
                        step={1}
                        format={DEGREES}
                        disabled={properties.disabled}
                        onValueChange={(angle) =>
                            angle !== undefined && properties.onShapeChange({ ...shape(), angle })
                        }
                    />
                )}
            </Show>

            {/* Center of a radial or conic gradient */}
            <Show when={centered()}>
                {(shape) => (
                    <PointFields
                        point={shape().center}
                        disabled={properties.disabled}
                        onPointChange={(center) => properties.onShapeChange({ ...shape(), center })}
                    />
                )}
            </Show>
        </>
    );
}

/** Render a place in a box as its two percents across and down. */
function PointFields(properties: {
    /** The place. */
    readonly point: BoxPoint;
    /** Whether it takes no input. */
    readonly disabled: boolean;
    /** Handle the place changing. */
    readonly onPointChange: (point: BoxPoint) => void;
}): JSX.Element {
    const locale = useLocale();

    return (
        <>
            <NumberField
                aria-label={locale.render(t.context("label")`Across`)}
                xstyle={styles.number}
                value={properties.point.x}
                min={0}
                max={1}
                step={STEP}
                format={PERCENT}
                disabled={properties.disabled}
                onValueChange={(x) =>
                    x !== undefined && properties.onPointChange({ ...properties.point, x })
                }
            />
            <NumberField
                aria-label={locale.render(t.context("label")`Down`)}
                xstyle={styles.number}
                value={properties.point.y}
                min={0}
                max={1}
                step={STEP}
                format={PERCENT}
                disabled={properties.disabled}
                onValueChange={(y) =>
                    y !== undefined && properties.onPointChange({ ...properties.point, y })
                }
            />
        </>
    );
}

/** Render a gradient's stops on a strip: pressing it adds one, dragging moves one. */
function GradientStrip(properties: {
    /** The gradient. */
    readonly gradient: Gradient;
    /** The selected stop's index. */
    readonly selected: number;
    /** Whether it takes no input. */
    readonly disabled: boolean;
    /** Handle a stop being selected. */
    readonly onSelect: (index: number) => void;
    /** Handle the gradient changing. */
    readonly onChange: (gradient: Gradient) => void;
    /** Handle a stop being removed. */
    readonly onRemove: (index: number) => void;
}): JSX.Element {
    // follow the strip's element
    const locale = useLocale();
    let track: HTMLElement | undefined;

    // read the place along the track under a pointer
    const placeOf = (event: PointerEvent): number => {
        const bounds = present(track, "the gradient track").getBoundingClientRect();

        return Math.min(Math.max((event.clientX - bounds.left) / bounds.width, 0), 1);
    };

    // drag a stop along the strip until the pointer lets go
    const drag = (
        index: number,
        event: PointerEvent & { readonly currentTarget: HTMLElement },
    ): void => {
        // take the pointer, so the stop follows it past the strip's ends
        properties.onSelect(index);
        const target = event.currentTarget;
        target.setPointerCapture(event.pointerId);

        // move the stop with the pointer, and stop following once the stop loses it
        const move = (moved: PointerEvent): void =>
            properties.onChange(properties.gradient.move(index, placeOf(moved)));
        const end = (): void => {
            target.removeEventListener("pointermove", move);
            target.removeEventListener("lostpointercapture", end);
        };
        target.addEventListener("pointermove", move);
        target.addEventListener("lostpointercapture", end);
    };

    // move and remove a stop by the keys, as a slider moves
    const press = (index: number, event: KeyboardEvent): void => {
        // read the step an arrow takes, Shift taking a larger one
        const stop = properties.gradient.stops[index];
        const step = event.shiftKey ? LARGE_STEP : STEP;
        const moves: Partial<Record<string, number>> = {
            ArrowLeft: -step,
            ArrowDown: -step,
            ArrowRight: step,
            ArrowUp: step,
        };
        const delta = moves[event.key];

        // move it by an arrow
        if (stop !== undefined && delta !== undefined) {
            event.preventDefault();
            properties.onChange(properties.gradient.move(index, stop.position + delta));
        }
        // move it to an end
        else if (event.key === "Home" || event.key === "End") {
            event.preventDefault();
            properties.onChange(properties.gradient.move(index, event.key === "Home" ? 0 : 1));
        }
        // remove it while two others stay
        else if (
            (event.key === "Delete" || event.key === "Backspace") &&
            properties.gradient.stops.length > 2
        ) {
            event.preventDefault();
            properties.onRemove(index);
        }
    };

    return (
        <div
            data-slot="gradient-picker-strip"
            dir="ltr"
            {...style.attrs(checkers.backdrop, styles.strip)}
        >
            <div
                {...style.attrs(
                    styles.fill(properties.gradient.reshape(GradientShape.rightward).css()),
                )}
            />
            <div
                ref={(element) => (track = element)}
                {...style.attrs(styles.track)}
                onPointerDown={(event) => {
                    // add a stop on the track itself, then drag it
                    if (event.target === event.currentTarget && !properties.disabled) {
                        const probe = new TokenProbe(event.currentTarget);
                        const resolve = (reference: string): string => probe.color(reference);
                        properties.onChange(properties.gradient.add(placeOf(event), resolve));
                        drag(properties.gradient.stops.length, event);
                    }
                }}
            >
                <For each={properties.gradient.stops}>
                    {(stop, index) => (
                        <div
                            role="slider"
                            tabindex={properties.disabled ? -1 : 0}
                            data-slot="gradient-picker-stop"
                            data-selected={properties.selected === index() ? "" : undefined}
                            aria-label={locale.render(t.context("label")`Stop ${index() + 1}`)}
                            aria-valuemin={0}
                            aria-valuemax={100}
                            aria-valuenow={Math.round(stop.position * 100)}
                            aria-valuetext={`${locale.number(stop.position, PERCENT)}, ${stop.color}`}
                            aria-disabled={properties.disabled ? "true" : undefined}
                            {...style.attrs(
                                state.focus,
                                styles.stop(`${String(stop.position * 100)}%`, stop.color),
                                properties.selected === index() && styles.selected,
                            )}
                            onPointerDown={(event) => {
                                // select the stop, then drag it
                                event.stopPropagation();
                                if (!properties.disabled) {
                                    drag(index(), event);
                                }
                            }}
                            onFocus={() => properties.onSelect(index())}
                            onKeyDown={(event) => !properties.disabled && press(index(), event)}
                        />
                    )}
                </For>
            </div>
        </div>
    );
}

/** Render an image paint's address, how it fills the box, and where it lines up. */
function ImageParts(properties: {
    /** The paint, an image once it has an address. */
    readonly value: Paint;
    /** Whether it takes no input. */
    readonly disabled: boolean;
    /** Handle the paint changing. */
    readonly onValueChange: (value: Paint) => void;
}): JSX.Element {
    // give an image once it has an address, starting it at the cover from the center
    const locale = useLocale();
    const image = (): (Paint & { kind: "image" }) | undefined =>
        properties.value.kind === "image" ? properties.value : undefined;
    const change = (next: Partial<Omit<Paint & { kind: "image" }, "kind">>): void => {
        const current = image() ?? Paint.image("");
        const paint = { ...current, ...next };
        if (paint.source.length > 0) {
            properties.onValueChange(paint);
        }
    };

    return (
        <>
            {/* Address */}
            <Input
                type="url"
                aria-label={locale.render(t.context("label")`Address`)}
                placeholder="https://"
                value={image()?.source ?? ""}
                disabled={properties.disabled}
                onChange={(event) => change({ source: event.currentTarget.value.trim() })}
            />

            {/* Fit and place */}
            <div {...style.attrs(styles.row)}>
                <ToggleGroup
                    variant="segmented"
                    size="sm"
                    aria-label={locale.render(t.context("label")`Fit`)}
                    disabled={properties.disabled || image() === undefined}
                    disallowEmptySelection
                    value={image()?.fit ?? "cover"}
                    onValueChange={(key) => {
                        const fit = ImageFit.safeParse(key).data;
                        if (fit !== undefined) {
                            change({ fit });
                        }
                    }}
                >
                    <For each={Object.entries(IMAGE_FITS)}>
                        {([key, fit]) => (
                            <ToggleGroupItem value={key}>
                                {locale.render(fit.title)}
                            </ToggleGroupItem>
                        )}
                    </For>
                </ToggleGroup>
                <PointFields
                    point={image()?.position ?? BoxPoint.center}
                    disabled={properties.disabled || image() === undefined}
                    onPointChange={(position) => change({ position })}
                />
            </div>
        </>
    );
}

/** Write a color as a picker shows it: itself, or what its token draws, which editing detaches. */
function drawn(value: Bindable<string>, resolve: Resolve): string {
    return Reference.is(value) ? resolve(value) : value;
}

/** Render a color's controls as design tools lay them out: area, eyedropper by sliders, text. */
function ColorControls(): JSX.Element {
    return (
        <>
            {/* Area of saturation and brightness */}
            <ColorArea />

            {/* Eyedropper beside the hue and opacity */}
            <div {...style.attrs(styles.sliders)}>
                <ColorEyeDropper />
                <div {...style.attrs(styles.stack)}>
                    <ColorSlider channel="hue" />
                    <ColorSlider channel="alpha" />
                </div>
            </div>

            {/* Text of the color, then its opacity as a number */}
            <div {...style.attrs(styles.color)}>
                <ColorField opacity="apart" />
                <ColorField channel="alpha" />
            </div>
        </>
    );
}

/** Read the way a gradient mixes its stops, the hue's way round counting only in OKLCH. */
function mixOf(gradient: Gradient): schema.Infer<typeof MixKey> {
    return gradient.space === "oklch" && gradient.hue === "longer"
        ? "oklch-longer"
        : gradient.space;
}
