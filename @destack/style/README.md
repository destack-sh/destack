# @destack/style

Describe colors and styles in the formats of the web, and style components with StyleX.

## Overview

`@destack/style` is Destack's styling layer, like StyleX with Tailwind's media queries and reset, and design values as schemas.
You describe colors and gradients in CSS Color 4, other values in the W3C design token format, and style components from one module.

1. **Values**: describe colors, gradients, fills, shadows and lengths with `Color`, `Gradient`, `FillStack` and the other value schemas.
2. **References**: put a theme's token such as `{space.4}` in place of a value with `Reference`.
3. **Motion**: ease changes and animate elements with `Transition` and `Motion`.
4. **Styles**: declare styles with `create`, lay them out with `media` and `frame`, and apply them with `attrs` and `attributes`.
5. **Stylesheet**: compile each package's styles into a stylesheet of its own with `styleExtension`.

For example, this is how you style a card with a lighter cyan, a soft shadow, a token's padding and a springy lift.

```ts
import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";

// describe the card's color and shadow
const fill = style.Color.parse(style.DEFAULT_HUES.cyan).to("oklch").with("lightness", 95);
const px = (value: number) => ({ value, unit: "px" }) as const;
const shadow = style.ShadowStack.css([
    {
        color: "#0000001f",
        offsetX: px(0),
        offsetY: px(8),
        blur: px(24),
        spread: px(-4),
        inset: false,
    },
]);

// pad it by the theme's token, and lift it with a spring
const padding = style.Dimension.css("{space.4}");
const lift = style.Transition.css(
    {
        duration: { milliseconds: 200 },
        delay: { milliseconds: 0 },
        timingFunction: { kind: "spring", duration: { milliseconds: 200 }, bounce: 0.1 },
    },
    ["box-shadow"],
);

// declare its layout, wider from the md breakpoint, and apply it with the values
const styles = style.create({
    card: { borderRadius: 12, width: { default: "100%", [media.md]: "24rem" } },
});
export const card = style.attributes(styles.card, {
    backgroundColor: fill.toString(),
    boxShadow: shadow,
    padding,
    transition: lift,
});
```

## Reference

### Values

#### Color

Styles and themes store a color as CSS text; `Color` parses the text, converts it between spaces and writes it back.

```ts
import { Color } from "@destack/style";

// read an orange, and darken it in OKLCH
const orange = Color.parse("#c2410c");
const dark = orange.to("oklch").with("lightness", 40).toString("hex");
```

`Color.to` converts between these spaces.

| Space                                        | CSS                      |
| -------------------------------------------- | ------------------------ |
| `rgb`, `hsl`, `hwb`                          | sRGB's functions         |
| `lab`, `lch`, `oklab`, `oklch`               | the perceptual functions |
| `display-p3` and the other predefined spaces | `color(display-p3 …)`    |
| `hsb`                                        | none: pickers show it    |

`Color.schema` checks a CSS color string under the id `style.color`.

```ts excerpt src/color/color.ts
export class Color {
    /** Parse a CSS color in hex, rgb(), hsl() or oklch(), and refuse any other text. */
    static parse(text: string): Color;
    /** Parse a CSS color, or return undefined for any other text. */
    static read(text: string): Color | undefined;
    /** Parse a CSS color, or the color of the token a reference points to. */
    static resolve(color: Bindable<string>, resolve: Resolve): Color;
    /** Convert the color to another space, mapped into the sRGB gamut for an sRGB space. */
    to(space: ColorSpace): Color;
    /** Set one channel of the color's own space, clamped to its range. */
    with(channel: ColorChannel, value: number): Color;
    /** Read the range of a channel of the color's space; its max is also what 100% means. */
    range(channel: ColorChannel): ColorChannelRange;
    /** Describe the color in words, such as a very dark grayish blue. */
    name(): ColorName;
    /** Measure the contrast of the color as text on a background. */
    contrast(background: Color, measure: ContrastMeasure): number;
    /** Blend the color over an opaque color in gamma-encoded sRGB, like CSS. */
    composite(under: Color): Color;
    /** Write the color as CSS reads it. */
    toString(format: ColorFormat = "hex"): string;
    /** Write the color as a color of the design token format, in HSB over sRGB. */
    token(): ColorToken;
}
```

#### HUES

`HUES` lists ten hues by meaning, such as `red` for danger, and `DEFAULT_HUES` gives each a color.

```ts
import { DEFAULT_HUES, HUES } from "@destack/style";

// pair each hue with its color without a theme
export const swatches = HUES.map((hue) => [hue, DEFAULT_HUES[hue]] as const);
```

#### Gradient

`Gradient` mixes color stops in a shape and a color space.

```ts
import { Gradient } from "@destack/style";

// fade a sky from light blue to navy, mixed in OKLCH
const sky = Gradient.between("#38bdf8", "#1e3a8a").blend("oklch", "shorter");
const css = sky.css();
```

Each change returns a new `Gradient`, so an editor can return to the previous one.

```ts excerpt src/gradient/gradient.ts
export class Gradient {
    /** Make a gradient from one color to another, to the right in OKLab. */
    static between(from: Bindable<string>, to: Bindable<string>): Gradient;
    /** Read the color at a position, or the color of the nearest stop beyond the ends. */
    at(position: number, resolve: Resolve): Color;
    /** Read the first stop. */
    first(): GradientStop;
    /** Add a stop at a position, in the color the gradient has there. */
    add(position: number, resolve: Resolve): Gradient;
    /** Move a stop to another position. */
    move(index: number, position: number): Gradient;
    /** Give a stop another color. */
    recolor(index: number, color: Bindable<string>): Gradient;
    /** Remove a stop, and refuse to leave fewer than two. */
    remove(index: number): Gradient;
    /** Blend in another space, round the hue wheel in one direction. */
    blend(space: GradientSpace, hue: GradientHue): Gradient;
    /** Spread the stops in another shape. */
    reshape(shape: GradientShape): Gradient;
    /** Change the kind of shape, and keep its angle and center. */
    to(kind: GradientShapeKind): Gradient;
    /** Write the gradient as the CSS gradient function its shape draws. */
    css(): string;
}
```

`GradientShape` sets where the stops spread.

| Shape                              | CSS                                                |
| ---------------------------------- | -------------------------------------------------- |
| `{ kind: "linear", angle }`        | `linear-gradient(90deg in oklab, …)`               |
| `{ kind: "radial", center }`       | `radial-gradient(at 50% 50% in oklab, …)`          |
| `{ kind: "conic", center, angle }` | `conic-gradient(from 0deg at 50% 50% in oklab, …)` |

`GradientSpace` and `GradientHue` set how two stops mix.

| Space   | Hue         | CSS                                       |
| ------- | ----------- | ----------------------------------------- |
| `oklab` |             | `linear-gradient(in oklab, …)`            |
| `oklch` | `"shorter"` | `linear-gradient(in oklch, …)`            |
| `oklch` | `"longer"`  | `linear-gradient(in oklch longer hue, …)` |
| `srgb`  |             | `linear-gradient(in srgb, …)`             |

#### FillStack

A box fills with a `FillStack`: layers top first, each a `Paint` with a blend mode.

```ts
import { FillStack } from "@destack/style";

// tint a sheet of paper blue
const fill = FillStack.css([
    { paint: { kind: "solid", color: "#0000ff33" }, blend: "multiply", isVisible: true },
    { paint: { kind: "solid", color: "#fffdf7" }, blend: "normal", isVisible: true },
]);
```

A hidden layer stays in the stack, and `FillStack.css` skips it.

```ts excerpt src/paint/paint.ts
declare const Paint: {
    /** Read the color a paint turns into: its own, its first stop's, or black for an image. */
    color(paint: Paint): Bindable<string>;
    /** Make an image paint of an address, covering the box from its center. */
    image(source: string): Paint & { readonly kind: "image" };
    /** Read the gradient a paint turns into: its own, its color fading out, or black to white. */
    gradient(paint: Paint, resolve: Resolve): GradientJson;
    /** Draw a paint as one CSS background layer, a color as a one-color gradient so it stacks. */
    layer(paint: Paint): PaintLayer;
};
```

`FillStack.css` writes the shown layers as `background-image`, `background-size` and the other background properties.

```ts excerpt src/fill/fill.ts
declare const FillStack: {
    /** Draw the shown layers as CSS background properties, none for no layer. */
    css(stack: readonly Fill[]): FillStyle;
    /** Draw the shown layers inside the letters of text, as CSS clips a background to text. */
    textCss(stack: readonly Fill[]): FillStyle & TextFillStyle;
};
```

#### Dimension

Each other value is a schema in the W3C design token format, with a `css` writer.

```ts
import { ShadowStack, Stroke } from "@destack/style";

// raise a card with a hairline and a soft drop
const hairline = { value: 1, unit: "px" } as const;
const border = Stroke.css({ color: "#00000014", width: hairline, align: "inside", style: "solid" });
const shadow = ShadowStack.css([
    {
        color: "#0000001f",
        offsetX: { value: 0, unit: "px" },
        offsetY: { value: 8, unit: "px" },
        blur: { value: 24, unit: "px" },
        spread: { value: -4, unit: "px" },
        inset: false,
    },
]);
```

Each value has an id under `style.` and writes CSS.

| Value            | Id                     | Shape                                                                          | CSS                                     |
| ---------------- | ---------------------- | ------------------------------------------------------------------------------ | --------------------------------------- |
| `Dimension`      | `style.dimension`      | `{ value: 12, unit: "px" }`                                                    | a length or percentage                  |
| `CubicBezier`    | `style.cubicBezier`    | `[0, 0, 0.58, 1]`, or a curve of `EASINGS`                                     | an easing function                      |
| `FontFamily`     | `style.fontFamily`     | `["Inter", "sans-serif"]`                                                      | `font-family`                           |
| `FontWeight`     | `style.fontWeight`     | `400`, or a weight of `FONT_WEIGHTS`                                           | `font-weight`                           |
| `FontStyle`      | `style.fontStyle`      | `"normal" \| "italic" \| "oblique"`                                            | `font-style`                            |
| `FontFeatures`   | `style.fontFeatures`   | `{ tnum: 1, liga: 0 }`                                                         | `font-feature-settings`                 |
| `FontVariations` | `style.fontVariations` | `{ wght: 650 }`                                                                | `font-variation-settings`               |
| `Typography`     | `style.typography`     | `{ fontFamily, fontSize, fontWeight, letterSpacing, lineHeight }`              | `font-*`, `line-height`                 |
| `TextFormat`     | `style.textFormat`     | `{ align, case, decoration, wrap, truncation }`                                | `text-*`, line clamping                 |
| `TextStroke`     | `style.textStroke`     | `{ color, width }`                                                             | `-webkit-text-stroke`                   |
| `Corners`        | `style.corners`        | `{ topLeft, topRight, bottomRight, bottomLeft }`                               | `border-radius`                         |
| `BoxSides`       | `style.boxSides`       | `{ top, right, bottom, left }`                                                 | `padding`, `margin`                     |
| `Size`           | `style.size`           | `{ width, height, minWidth, maxWidth, minHeight, maxHeight }`                  | `width: fit-content \| stretch`, limits |
| `Position`       | `style.position`       | `{ kind, x, y }`, each a `Constraint`: start, end, both, center or scale       | `position`, insets, auto margins        |
| `Opacity`        | `style.opacity`        | `0.8`                                                                          | `opacity`                               |
| `Overflow`       | `style.overflow`       | `"visible" \| "hidden" \| "clip" \| "scroll" \| "auto"`                        | `overflow`                              |
| `Stroke`         | `style.stroke`         | `{ color, width, style, align }`                                               | `border` inside, `outline` outside      |
| `Shadow`         | `style.shadow`         | `{ color, offsetX, offsetY, blur, spread, inset }`                             | one of `box-shadow`                     |
| `ShadowStack`    | `style.shadowStack`    | `Shadow[]`                                                                     | `box-shadow`                            |
| `Filter`         | `style.filter`         | `{ kind: "blur", radius }`, `{ kind: "saturate", amount }`, …                  | one filter function                     |
| `FilterStack`    | `style.filterStack`    | `Filter[]`                                                                     | `filter`, `backdrop-filter`             |
| `Transform`      | `style.transform`      | `{ x, y, rotate, scaleX, scaleY }`                                             | `translate`, `rotate`, `scale`          |
| `Layout`         | `style.layout`         | `{ direction, gap, align, justify, isWrapping, padding }`                      | flexbox and auto layout                 |
| `Transition`     | `style.transition`     | `{ duration, delay, timingFunction }`, times as `@destack/schema`'s `Duration` | `transition`                            |

`Quantity.parse` reads a length as a person types it, sums included.

```ts
import { Quantity } from "@destack/style";

// read a width typed into a field
const width = Quantity.parse("2 * 1.5rem"); // 3rem
```

#### Palette

`Palette` is a schema of a list of colors, which a caller bounds in length.

```ts
import { Palette } from "@destack/style";

// take three to eight colors
const Swatches = Palette.min(3).max(8);
```

### References

A `Bindable` value takes a `Reference` to a token, such as `{space.4}`, in its place.

```ts
import { Dimension, Reference } from "@destack/style";

// pad by a token, or by a length
const padding = Dimension.css("{space.4}"); // var(--destack-space-4)
const path = Reference.path("{space.4}"); // ["space", "4"]
```

A theme sets one custom property per token, so a reference turns into `var(…)` in CSS.

```ts excerpt src/reference/reference.ts
declare const Reference: {
    /** Type a reference to a token of a type, so an input offers that type's tokens. */
    of(type: TokenType);
    /** Report whether a value is a reference to a token. */
    is(value: unknown): value is Reference;
    /** Read the path of the token a reference points at, such as `["space", "4"]`. */
    path(reference: Reference): readonly string[];
    /** Write a reference as CSS reads it: the custom property the theme sets for its token. */
    css(reference: Reference): string;
};
```

### Motion

#### Transition

`Transition` eases a change with a curve, steps or a spring.

```ts
import { Transition } from "@destack/style";

// settle with a little bounce in 400ms
const transition = Transition.css(
    {
        duration: { milliseconds: 400 },
        delay: { milliseconds: 0 },
        timingFunction: { kind: "spring", duration: { milliseconds: 400 }, bounce: 0.2 },
    },
    ["opacity", "transform"],
);
```

`TimingFunction.css` writes each kind as a CSS easing function.

| Timing function                                 | CSS                  |
| ----------------------------------------------- | -------------------- |
| `[0.25, 0.1, 0.25, 1]`, or a curve of `EASINGS` | `cubic-bezier(…)`    |
| `{ kind: "steps", count, position }`            | `steps(4, jump-end)` |
| `{ kind: "spring", duration, bounce }`          | `linear(…)`, sampled |

#### Motion

A `Motion` declares how an element moves: between its states, as it enters and exits, and in its animations.

```ts
import { Motion } from "@destack/style";

// declare a button that lifts on hover, then write its CSS
declare const lift: Motion;
const motion = Motion.css(lift, ".save", "save");
```

`Motion.css` writes the states as transitions, and the animations as keyframes and scroll timelines.

```ts excerpt src/motion/motion.ts
const motionJson = schema.object({
    /** How it moves back to rest from a state. */
    transition: Transition,
    /** The frame of each state. */
    states: schema.array(MotionFrame.extend({ state: MotionState })),
    /** The frame it enters from, no values to appear at once. */
    enter: MotionFrame,
    /** The frame it exits to as it hides, no values to vanish at once. */
    exit: MotionFrame,
    /** Its animations. */
    animations: schema.array(MotionAnimation),
    /** How it delays its children's entries, exits and animations. */
    stagger: Stagger,
    /** The name it morphs under between views, none to cross-fade with the page. */
    viewTransition: schema.union([schema.literal("none"), ViewTransitionName]),
});

declare const Motion: {
    /** Write a motion as CSS rules for a selector, its keyframes named after a prefix. */
    css(motion: Motion, selector: string, name: string): string;
};
```

### Styles

#### attrs

`create` and the other style verbs are StyleX's; `attrs` returns the `class` and `style` attributes Solid takes.

```ts
import * as style from "@destack/style";

// apply a row's styles, the selected ones winning
const styles = style.create({ row: { padding: 8 }, selected: { fontWeight: 600 } });
export const row = (isSelected: boolean) => style.attrs(styles.row, isSelected && styles.selected);
```

`attributes` adds an inline style after the styles, for a value known only at run time.

```ts excerpt src/stylex/attributes.ts
/** Return the class and style attributes of StyleX styles, later styles winning. */
export function attrs(...styles: Styles[]): StyleAttributes;
/** Return the class and style attributes of StyleX styles, then an inline style. */
export function attributes(styles: Styles, inline?: InlineStyle | false | null): StyleAttributes;
```

#### media

`media` from `@destack/style/media.stylex` has Tailwind's breakpoints and media variants.

| Constant                                     | Query                                            |
| -------------------------------------------- | ------------------------------------------------ |
| `sm`, `md`, `lg`, `xl`, `2xl`                | a screen at least 40, 48, 64, 80 or 96 rem wide  |
| `maxSm`, `maxMd`, `maxLg`, `maxXl`, `max2xl` | a screen narrower than 40, 48, 64, 80 or 96 rem  |
| `hover`                                      | a primary pointer that hovers                    |
| `pointerCoarse`                              | a coarse primary pointer, such as a finger       |
| `motionReduce`, `motionSafe`                 | a person who asked for less motion, or allows it |
| `contrastMore`                               | a person who asked for more contrast             |
| `print`                                      | a printed page                                   |
| `portrait`, `landscape`                      | a screen held upright or sideways                |

#### frame

`frame` from `@destack/style/frame.stylex` sets the columns, margins and gutters of a page grid on the breakpoints of `media`, like Material's layout grid.

| Variable  | Value                                 |
| --------- | ------------------------------------- |
| `columns` | 4 columns, 8 from `sm`, 12 from `lg`  |
| `margin`  | 16px beside the frame, 24px from `sm` |
| `gutter`  | 16px between columns, 24px from `sm`  |
| `max`     | `80rem`, the widest the frame grows   |

A page reads the grid from the variables.

```ts
import { frame } from "@destack/style/frame.stylex";

// lay a page out on the frame's columns
export const page = style.create({
    page: {
        columnGap: frame.gutter,
        display: "grid",
        gridTemplateColumns: `repeat(${frame.columns}, minmax(0, 1fr))`,
        marginInline: "auto",
        width: `min(${frame.max}, 100% - 2 * ${frame.margin})`,
    },
});
```

### Stylesheet

`styleExtension` compiles the styles of every package that depends on `@destack/style`.
`virtual:stylex.css` is the stylesheet of a build, and a page also links those of the packages it imports.

| Layer               | What it contains                                 |
| ------------------- | ------------------------------------------------ |
| `base`              | `preflight.css` and the theme's element defaults |
| StyleX's own layers | component styles, which win over `base`          |

## Examples

### Set a width at run time

`attributes` adds an inline style for a value known only at run time.

```ts
import * as style from "@destack/style";

// declare the bar's fixed height
const styles = style.create({ bar: { height: "0.5rem", backgroundColor: "currentColor" } });

/** Return a progress bar's attributes at a ratio from 0 to 1. */
export function progressBar(ratio: number) {
    return style.attributes(styles.bar, { width: `${ratio * 100}%` });
}
```

### Override variables under an element

`defineVars` declares custom properties with defaults, and `createTheme` gives them other values under an element.

```ts
import * as style from "@destack/style";

// declare a card's colors, and a theme for a highlighted card
export const card = style.defineVars({ fill: "white", ink: "black" });
const highlighted = style.createTheme(card, { fill: "lightyellow" });

// style the card with its variables
const styles = style.create({ card: { backgroundColor: card.fill, color: card.ink } });

/** Return a card's attributes, highlighted or not. */
export function cardAttributes(isHighlighted: boolean) {
    return style.attrs(isHighlighted && highlighted, styles.card);
}
```

### Hover only with a pointer that hovers

Put `:hover` inside `media.hover`, so a tap leaves no hover behind.

```ts
import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";

// tint the row on hover, on devices that hover
export const styles = style.create({
    row: {
        backgroundColor: {
            default: "transparent",
            [media.hover]: { default: "transparent", ":hover": "rgb(0 0 0 / 0.05)" },
        },
    },
});
```

## Comparison

### StyleX

Styles, variables and themes are StyleX's, exported from here so a package imports one module.

| StyleX                                    | `@destack/style`           | Difference                        |
| ----------------------------------------- | -------------------------- | --------------------------------- |
| `stylex.create`, `props`, `defineVars`, … | `style.create`, `props`, … |                                   |
| `stylex.attrs`                            | `attrs`, `attributes`      | `attributes` adds an inline style |
| the bundler plugin's stylesheet           | `virtual:stylex.css`       | one stylesheet for each package   |

### Tailwind

Media constants and the reset follow Tailwind v4, written as StyleX conditions instead of class prefixes.

| Tailwind                                | `@destack/style`                              | Difference                  |
| --------------------------------------- | --------------------------------------------- | --------------------------- |
| `sm:`, `max-sm:`, …                     | `media.sm`, `media.maxSm`, …                  |                             |
| `motion-reduce:`, `contrast-more:`, …   | `media.motionReduce`, `media.contrastMore`, … |                             |
| `hover:` inside `@media (hover: hover)` | `media.hover`                                 | a condition around `:hover` |
| `@layer base` preflight                 | `preflight.css`                               |                             |
