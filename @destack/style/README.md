# @destack/style

Describe colors and styles as the web does, and style components with StyleX.

## Overview

`@destack/style` is design values as schemas, and StyleX with Tailwind's media queries and preflight, all from one module.
Colors and gradients follow CSS Color 4 and CSS's gradients, and the other values follow the W3C design token format.

1. **Values**: describe colors, gradients, fills, shadows and lengths with `Color`, `Gradient`, `FillStack` and the other value schemas.
2. **References**: put a theme's token such as `{space.4}` in place of a value with `Reference`.
3. **Motion**: ease changes and animate elements with `Transition` and `Motion`.
4. **Styles**: declare styles with `create`, lay them out with `media` and `frame`, and apply them with `attrs` and `attributes`.
5. **Stylesheet**: compile every package's styles into one stylesheet with `styleExtension`.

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

#### Colors

`Color` reads, converts and writes a CSS Color 4 color.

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

`Color.schema` checks a CSS color string, with the id `style.color`.

| Verb                            | What it does                                                              |
| ------------------------------- | ------------------------------------------------------------------------- |
| `Color.parse(text)`             | reads a CSS color, failing on any other text                              |
| `Color.read(text)`              | reads a CSS color, undefined for any other text                           |
| `Color.resolve(color, resolve)` | reads a color or the token a reference points to                          |
| `Color.to(space)`               | converts it to another space                                              |
| `Color.with(channel, value)`    | changes one channel, such as `lightness` or `alpha`                       |
| `Color.range(channel)`          | answers the values a channel of its space takes                           |
| `Color.name()`                  | names its hue and lightness in a person's words                           |
| `Color.contrast(other, which)`  | measures it as text on another, by `apca` or `wcag`                       |
| `Color.composite(under)`        | blends it over an opaque color                                            |
| `Color.toString(format)`        | writes it as `hex` or any space's function, such as `color(display-p3 …)` |
| `Color.token()`                 | writes it as the design token format's color object                       |

#### Hues

`HUES` lists ten hues by meaning, such as `red` for danger, and `DEFAULT_HUES` gives each a color.

```ts
import { DEFAULT_HUES, HUES } from "@destack/style";

// pair each hue with its color without a theme
export const swatches = HUES.map((hue) => [hue, DEFAULT_HUES[hue]] as const);
```

#### Gradients

`Gradient` mixes color stops in a shape and a color space.

```ts
import { Gradient } from "@destack/style";

// fade a sky from light blue to navy, mixed in OKLCH
const sky = Gradient.between("#38bdf8", "#1e3a8a").blend("oklch", "shorter");
const css = sky.css();
```

Each change returns a new `Gradient`.

| Verb                             | What it does                                       |
| -------------------------------- | -------------------------------------------------- |
| `Gradient.between(from, to)`     | makes a gradient to the right in OKLab             |
| `Gradient.at(position, resolve)` | mixes the color at a position                      |
| `Gradient.first()`               | reads the stop at its start                        |
| `Gradient.add(position)`         | adds a stop with the color already there           |
| `Gradient.move(index, position)` | moves a stop to another position                   |
| `Gradient.recolor(index, color)` | gives a stop another color                         |
| `Gradient.remove(index)`         | removes a stop, keeping at least two               |
| `Gradient.blend(space, hue)`     | mixes it in another space and hue direction        |
| `Gradient.reshape(shape)`        | spreads its stops in another shape                 |
| `Gradient.to(kind)`              | changes the shape's kind, keeping angle and center |
| `Gradient.css()`                 | writes it as the CSS function its shape draws      |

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

#### Paints and fills

`Paint` fills one layer of a box, and `FillStack` stacks layers top first.

```ts
import { FillStack } from "@destack/style";

// tint a sheet of paper blue
const fill = FillStack.css([
    { paint: { kind: "solid", color: "#0000ff33" }, blend: "multiply", isVisible: true },
    { paint: { kind: "solid", color: "#fffdf7" }, blend: "normal", isVisible: true },
]);
```

`FillStack` writes a stack as CSS backgrounds.

| Verb                       | What it does                                                       |
| -------------------------- | ------------------------------------------------------------------ |
| `Paint.black`              | the paint a box and a new layer start at                           |
| `Paint.layer(paint)`       | draws a paint as one CSS background layer                          |
| `Paint.color(paint)`       | reads the color a paint turns into                                 |
| `Paint.gradient(paint)`    | reads the gradient a paint turns into, a color fading out          |
| `Paint.image(source)`      | makes an image paint covering the box from its center              |
| `FillStack.css(stack)`     | draws the shown layers as `background-image`, `-size` and the rest |
| `FillStack.textCss(stack)` | fills text with the layers through CSS's text background clip      |

#### Lengths and effects

Each other value is a schema after the W3C design token format, with a `css` writer.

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

#### Palettes

`Palette` is a list of colors.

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

`Reference` reads and writes token paths.

| Verb                        | What it does                                             |
| --------------------------- | -------------------------------------------------------- |
| `Reference.of(type)`        | types a reference, so an input offers that type's tokens |
| `Reference.is(value)`       | tells a reference from a value                           |
| `Reference.path(reference)` | reads its path                                           |
| `Reference.css(reference)`  | writes it as its custom property                         |

### Motion

#### Timing

`Transition` eases a change with a curve, steps or a spring.

```ts
import { Transition } from "@destack/style";

// settle with a little bounce in 400ms
const css = Transition.css(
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

`Motion` declares how an element moves, and `Motion.css` writes it as CSS.

```ts
import { Motion } from "@destack/style";

// declare a button that lifts on hover, then write its CSS
declare const lift: Motion;
const css = Motion.css(lift, ".save", "save");
```

`Motion.css` writes states as transitions, and animations as keyframes and scroll timelines.

| Field            | What it holds                                                    |
| ---------------- | ---------------------------------------------------------------- |
| `transition`     | how it moves back to rest from a state                           |
| `states`         | the frame of `hover`, `press`, `focus` or `open`                 |
| `enter`, `exit`  | the frames it enters from and exits to                           |
| `animations`     | tracks of keyframes, over time, a scroller or the element's view |
| `stagger`        | how it delays each child, one after another                      |
| `viewTransition` | the name it morphs under between views                           |

### Styles

#### StyleX

`create` and the other style verbs are StyleX's, and `attrs` applies styles as Solid takes them.

```ts
import * as style from "@destack/style";

// apply a row's styles, the selected ones winning
const styles = style.create({ row: { padding: 8 }, selected: { fontWeight: 600 } });
export const row = (isSelected: boolean) => style.attrs(styles.row, isSelected && styles.selected);
```

`@destack/style` adds three names to StyleX.

| Verb                         | What it does                                                                     |
| ---------------------------- | -------------------------------------------------------------------------------- |
| `attrs(...styles)`           | answers `{ class, style }` for styles, later ones winning                        |
| `attributes(styles, inline)` | answers `{ class, style }` with an inline style after StyleX's                   |
| `Styles`                     | the type `attrs` takes: compiled styles, falsy values, and nested arrays of both |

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

`frame` from `@destack/style/frame.stylex` is Material's layout grid on Tailwind's breakpoints.

| Variable  | Value                                 |
| --------- | ------------------------------------- |
| `columns` | 4 columns, 8 from `sm`, 12 from `lg`  |
| `margin`  | 16px beside the frame, 24px from `sm` |
| `gutter`  | 16px between columns, 24px from `sm`  |
| `max`     | `80rem`, the widest the frame grows   |

A page reads the grid from the variables.

```ts
import * as style from "@destack/style";
import { frame } from "@destack/style/frame.stylex";

// lay a page out on the frame's columns
export const styles = style.create({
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
`virtual:stylex.css` is the one stylesheet of a build and its dependencies.

| Layer               | What it holds                                    |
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

/** Answer a progress bar's attributes at a ratio from 0 to 1. */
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

/** Answer a card's attributes, highlighted or not. */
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

Styles, variables and themes are StyleX's, exported from here.

| StyleX                                    | `@destack/style`           | Difference                                                         |
| ----------------------------------------- | -------------------------- | ------------------------------------------------------------------ |
| `stylex.create`, `props`, `defineVars`, … | `style.create`, `props`, … | The same.                                                          |
| `stylex.attrs`                            | `attrs`, `attributes`      | `attributes` adds an inline style after StyleX's own.              |
| the bundler plugin's stylesheet           | `virtual:stylex.css`       | Gathers the rules of every dependency's build into one stylesheet. |

### Tailwind

Media constants and the reset follow Tailwind v4.

| Tailwind                                | `@destack/style`                              | Difference                                 |
| --------------------------------------- | --------------------------------------------- | ------------------------------------------ |
| `sm:`, `max-sm:`, …                     | `media.sm`, `media.maxSm`, …                  | The same breakpoints in StyleX conditions. |
| `motion-reduce:`, `contrast-more:`, …   | `media.motionReduce`, `media.contrastMore`, … | The same queries.                          |
| `hover:` inside `@media (hover: hover)` | `media.hover`                                 | Written as a condition around `:hover`.    |
| `@layer base` preflight                 | `preflight.css`                               | The same reset, in the `base` layer.       |
