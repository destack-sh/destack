# @destack/theme

Theme views with a page, an accent and ten hues, solved for contrast in light and dark.

## Overview

`@destack/theme` is a person's theme, like shadcn/ui's roles with Radix Themes' radius and scaling.
You give `defineTheme` a few seeds, which it solves into colors for contrast in light and dark, and views read them from `tokens.stylex`.

1. **Themes**: declare a theme from a few seeds with `defineTheme`, or take a built-in one such as `destackTheme`.
2. **Display**: compute a theme's custom properties for a person's `Display` with `Theme.variables`.
3. **Tokens**: style views by role and meaning with `color`, `swatch`, `space` and the other constants of `tokens.stylex`.
4. **Styles**: share text styles, control states and overlay transitions with `text`, `truncate`, `clamp`, `direction`, `state` and `transition`.
5. **Motion**: move every part the same way with the `motion` tokens and the shared styles.
6. **Contrast**: check that every role reads on its ground with `Theme.requireContrast`.

For example, this is how you declare a theme, display it in dark, style a card with its tokens, and check its contrast.

```ts
import * as style from "@destack/style";
import { DEFAULT_DISPLAY } from "@destack/theme";
import { defineTheme } from "@destack/theme/declare";
import { surface } from "@destack/theme/surface";
import { text } from "@destack/theme/text";
import { color, space, swatch } from "@destack/theme/tokens.stylex";

// declare a warm theme with an orange accent
export const harbour = defineTheme({
    name: "harbour",
    base: "#8d8d86",
    accent: "#c2410c",
});

// compute its custom properties for a dark display
export const variables = harbour.variables({ ...DEFAULT_DISPLAY, appearance: "dark" });

// style a card and its tag with the tokens
const styles = style.create({
    card: { color: color.foreground, padding: space[4] },
    tag: { backgroundColor: swatch.accentTint, color: swatch.accentTintText },
});
export const card = style.attrs(surface.card, styles.card);
export const tag = style.attrs(text.xs, styles.tag);

// throw where a role reads below its floor
harbour.requireContrast();
```

## Reference

### Themes

`defineTheme` declares a theme from seeds, and every field but `name` is optional.

```ts excerpt src/theme/theme.ts
/** A theme as authored, every field beside the name optional. */
export const ThemeDefinition = schema
    .object({
        /** The name, package-local for a declared theme. */
        name: ThemeName,
        /** The seed of surfaces, text and lines, slate when absent. */
        base: HexColor.exactOptional(),
        /** The seed of primary actions, checked controls, focus and the first chart series. */
        accent: Accent.exactOptional(),
        /** The page, text and quiet fills by day and by night, which lines then follow. */
        ground: schema
            .object({
                /** The ground by day. */
                light: Ground,
                /** The ground by night. */
                dark: Ground,
            })
            .exactOptional(),
        /** The seeds of the hues: the base for gray, Destack's own for each one left out. */
        hues: schema.partialRecord(Hue, HexColor).exactOptional(),
        /** The corner treatment, medium when absent. */
        radius: Radius.exactOptional(),
        /** The interface scale, 100% when absent. */
        scaling: Scaling.exactOptional(),
        /** The faces of interface, heading and code text. */
        fonts: schema
            .object({
                /** The interface face, the system's when absent. */
                text: Display.shape.typeface.unwrap().exactOptional(),
                /** The heading face, the interface face when absent. */
                display: Typeface.exactOptional(),
                /** The code face, the system's when absent. */
                code: Typeface.exactOptional(),
            })
            .exactOptional(),
        /** The text styles the theme changes, such as lighter headings for its font. */
        text: schema.partialRecord(TextStyleName, TextOverride).exactOptional(),
        /** The density a person's density setting overrides, regular when absent. */
        density: Density.exactOptional(),
        /** The roles the theme replaces after its ground, with a palette's tone or colors. */
        roles: schema.partialRecord(RoleName, RoleOverride).exactOptional(),
        /** The defaults it gives components, such as the weight of every icon. */
        components: schema.array(ComponentDefaults).exactOptional(),
    })
    .meta({ id: "theme.theme", title: "Theme" });
```

`@destack/theme/declare` exports Destack's own themes.

| Export         | What it is                                                  |
| -------------- | ----------------------------------------------------------- |
| `destackTheme` | the default theme                                           |
| `THEMES`       | the default theme and eleven moon themes, such as `ioTheme` |

### Display

`Theme.variables` computes a theme's custom properties for a person's `Display`.

```ts
import { DEFAULT_DISPLAY } from "@destack/theme";
import { destackTheme } from "@destack/theme/declare";

// the default theme in dark, with larger text
const variables = destackTheme.variables({
    ...DEFAULT_DISPLAY,
    appearance: "dark",
    textSize: "large",
});
```

A `null` field takes the theme's value.

```ts excerpt src/theme/display.ts
/** How a person wants pages displayed, each choice read from its setting. */
export const Display = schema.object({
    /** The appearance: light, dark, or the device's with system. */
    appearance: Appearance,
    /** The size of text. */
    textSize: TextSize,
    /** The spacing of controls, or null for the theme's. */
    density: Density.nullable(),
    /** The contrast: standard, more, or the device's with system. */
    contrast: Contrast,
    /** The motion: full, reduced, or the device's with system. */
    motion: Motion,
    /** A hue or a color in place of the theme's accent, or null for the theme's. */
    accent: Accent.nullable(),
    /** The interface face, or null for the theme's. */
    typeface: Typeface.exclude(["systemMono", "fraunces"]).nullable(),
});
```

### Tokens

`tokens.stylex` exports each kind of token as StyleX constants, such as `color`, `swatch` and `space`.

```ts
import * as style from "@destack/style";
import { radius, space, swatch } from "@destack/theme/tokens.stylex";

// style a card and its tag
export const styles = style.create({
    card: { borderRadius: radius[2], padding: space[4] },
    tag: { backgroundColor: swatch.cyanTint, color: swatch.cyanTintText },
});
```

### Styles

`text`, `state` and `transition` are shared StyleX styles for text, control states and overlays.

```ts
import * as style from "@destack/style";
import { state } from "@destack/theme/state";
import { text } from "@destack/theme/text";

// a small button with the shared hover and focus ring
export const button = [text.sm, state.hover, state.focus];
export const attributes = style.attrs(button);
```

### Motion

Every part moves through the `motion` tokens and the `state` and `transition` styles, never through values of its own.
The `style-motion` lint refuses timing a part writes out, and layout outside `transitionProperty`.

| Rule             | Standard                                                                                                                                |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| What moves       | `opacity` and `transform`; layout only through the lists of `transitionProperty` in `motion.stylex`.                                    |
| Durations        | `durationShort` for hover and press, `durationMedium` for overlays, `durationLong` for drawers; loops take multiples of `durationLong`. |
| Easing           | `easingEmphasised` for things that enter, `easingStandard` for movement within the screen, linear for spins and sweeps.                 |
| Exits            | Two thirds of the entrance.                                                                                                             |
| Press            | Buttons with a surface shrink to 0.97 through `state.press`; quiet and link buttons and rows stay still.                                |
| Overlays         | Grow from 0.96 at the side they are anchored to, never from nothing.                                                                    |
| Keyboard         | Overlays opened or closed from the keyboard appear at once, through `data-instant`.                                                     |
| Frequent actions | Typing, list navigation and the command menu do not animate.                                                                            |
| Reduced motion   | Movement drops to a fade of at least 150 ms.                                                                                            |

A part with its own transition takes the tokens.

```ts
import * as style from "@destack/style";
import { motion } from "@destack/theme/tokens.stylex";

// fade a hint in on the short duration
export const styles = style.create({
    hint: {
        transitionProperty: "opacity",
        transitionDuration: motion.durationShort,
        transitionTimingFunction: motion.easingStandard,
    },
});
```

### Contrast

`Theme.requireContrast` throws where a role reads below its APCA or WCAG floor.

```ts
import { destackTheme } from "@destack/theme/declare";

// check the standard level, then measure muted text in dark
destackTheme.requireContrast([0]);
const lc = destackTheme.resolve("dark", 0).contrast("mutedForeground", "apca");
```

## Examples

### Fill in the hues

`hues` sets the colors of tags, statuses and charts, and a hue left out takes Destack's.

```ts
import { defineTheme } from "@destack/theme/declare";

// fill in four hues
export const solar = defineTheme({
    name: "solar",
    base: "#839496",
    accent: "blue", // #268bd2
    hues: { red: "#dc322f", yellow: "#b58900", green: "#859900", blue: "#268bd2" },
});

solar.seed("green"); // #859900
solar.seed("purple"); // #8e4ec6
solar.seed("gray"); // #839496
```

### Style a tag and a status

`swatch` draws each hue and status as a solid fill with its label, a tint with its text, text, and a mark.

```ts
import * as style from "@destack/style";
import { space, swatch } from "@destack/theme/tokens.stylex";

// style by meaning
export const styles = style.create({
    tag: { backgroundColor: swatch.cyanTint, color: swatch.cyanTintText, padding: space[1] },
    remove: { backgroundColor: swatch.destructiveSolid, color: swatch.destructiveLabel }, // red
    warning: { color: swatch.warningText }, // yellow
    line: { stroke: swatch.series2Mark }, // farthest from the accent
});
```

### Style a page

`color` draws the neutral roles, each reading on every ground it sits on.
Surfaces are opaque and set the ground of their content, layers are translucent and work on every surface.

| Kind    | Tokens                                                                                  | Examples                                        |
| ------- | --------------------------------------------------------------------------------------- | ----------------------------------------------- |
| Surface | `surface.page`, `surface.sidebar`, `surface.card`, `surface.popover`, `surface.overlay` | frame, chrome, Card, menus                      |
| Layer   | `color.muted`, `color.hover`, `color.selected`, `color.border`                          | quiet fills, state layers, lines                |
| Ground  | `surfaces.ground`                                                                       | rings, knock-out borders, sticky headers, tints |
| Inverse | `color.foreground` fill, `color.inverse` text                                           | tooltips, toasts                                |

Compose a surface, then read the ground where content cuts itself out of it.

```ts
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { surface } from "@destack/theme/surface";
import { surfaces } from "@destack/theme/surface.stylex";
import { color, stroke } from "@destack/theme/tokens.stylex";

// style by role, the surfaces setting the ground their content reads
export const styles = style.create({
    page: { color: color.foreground },
    card: { borderColor: color.border },
    avatar: { boxShadow: `0 0 0 ${stroke.ring} ${surfaces.ground}` },
    caption: { color: color.mutedForeground },
});
export const page = [surface.page, styles.page];
export const card = [surface.card, styles.card];
export const caption = [text.xs, styles.caption];
```

### Display a theme for a person

`Display` sets a person's appearance, sizes, contrast, motion, typeface and accent over a theme.

```ts
import type { Display } from "@destack/theme";
import { titanTheme } from "@destack/theme/declare";

// set a person's display
const display: Display = {
    appearance: "dark",
    textSize: "large",
    density: null, // the theme's
    contrast: "system", // the device's
    motion: "reduced",
    accent: "blue", // the theme's own blue
    typeface: "inter",
};
const variables = titanTheme.variables(display);
```

### Override a role

`roles` replaces a role with explicit colors, or derives it from another role.

```ts
import { defineTheme } from "@destack/theme/declare";

// replace two roles
export const paper = defineTheme({
    name: "paper",
    roles: {
        background: { light: "#f8f5ee", dark: "#0b2029" },
        border: { from: "foreground", lightness: { light: 0, dark: 0 }, alpha: 0.2 }, // a fifth of the ink
    },
});
```

### Tune the type scale

`text` changes a style's size, weight, tracking or font, with fluid sizes growing from a 360px to a 1280px window.

```ts
import { defineTheme } from "@destack/theme/declare";

// tune three styles
export const publication = defineTheme({
    name: "publication",
    text: {
        base: { size: 15 },
        "5xl": { size: { min: 32, max: 48 }, weight: "medium", tracking: -0.02 },
        xs: { font: "code", tracking: 0.1 },
    },
});
```

### Draw lighter icons

`components` sets the default of a component's declared property, under any value its caller passes.

```ts
import { defineTheme } from "@destack/theme/declare";

// draw every icon in light strokes
export const pencil = defineTheme({
    name: "pencil",
    components: [{ package: "@destack/ui", name: "icon", values: { weight: "light" } }],
});
```

### Theme a nested surface

`rebase` derives a theme over another background, such as a selected row's.

```ts
import { DEFAULT_DISPLAY } from "@destack/theme";
import { destackTheme } from "@destack/theme/declare";

// derive the theme over a selected row
const selected = destackTheme.rebase({ light: "#c9d8ff", dark: "#1d2f66" });
const variables = selected.variables(DEFAULT_DISPLAY);
```

### Check a theme's contrast

`requireContrast` throws where text reads below its APCA floor or a label below WCAG's 4.5 to 1.

```ts
import { titanTheme } from "@destack/theme/declare";

// check its contrast
titanTheme.requireContrast([0]); // standard
titanTheme.requireContrast(); // every level
```

### Measure a contrast

`Color.contrast` of `@destack/style` measures a color on another by APCA or WCAG, and `Resolution.contrast` a role.

```ts
import { Color } from "@destack/style";
import { destackTheme } from "@destack/theme/declare";

// measure two colors and a role
Color.parse("#ffffff").contrast(Color.parse("#c75300"), "wcag");
destackTheme.resolve("dark", 0).contrast("mutedForeground", "apca");
```

## Comparison

### Radix Themes

`defineTheme` takes Radix Themes' `radius` and `scaling`, and replaces its color names with a hue or any color.

```ts
import { defineTheme } from "@destack/theme/declare";

// declare <Theme accentColor="blue" radius="large">
export const theme = defineTheme({
    name: "notes",
    accent: "blue", // accentColor, the theme's own blue
    base: "#8b8d98", // grayColor
    radius: "large",
    scaling: "105%",
    density: "compact",
});
```

The props of `<Theme>` map to the fields of a theme.

| Radix Themes  | `@destack/theme` | Difference                      |
| ------------- | ---------------- | ------------------------------- |
| `accentColor` | `accent`         | a hue or any color              |
| `grayColor`   | `base`           | any color                       |
| `radius`      | `radius`         |                                 |
| `scaling`     | `scaling`        |                                 |
| none          | `density`        | a person's setting overrides it |

### shadcn/ui

`color` has shadcn/ui's neutral variables, and `swatch` its colored ones.

```ts
import * as style from "@destack/style";
import { color, swatch } from "@destack/theme/tokens.stylex";

// style by Destack's tokens
export const styles = style.create({
    card: { backgroundColor: color.card, color: color.foreground }, // bg-card
    primary: { backgroundColor: swatch.accentSolid, color: swatch.accentLabel }, // bg-primary
    destructive: { backgroundColor: swatch.destructiveTint }, // bg-destructive/10
    row: { backgroundColor: { default: null, ":hover": color.hover } }, // hover:bg-accent
    line: { stroke: swatch.series2Mark }, // --chart-2
});
```

The variables of shadcn/ui map to tokens.

| shadcn/ui                  | `@destack/theme`                 | Difference                   |
| -------------------------- | -------------------------------- | ---------------------------- |
| `--card`, `--foreground`   | `color.card`, `color.foreground` |                              |
| `--primary`                | `swatch.accentSolid`             | solved for contrast          |
| `--destructive`            | `swatch.destructiveSolid`        | also a tint, text and a mark |
| `--accent` for hover       | `color.hover`                    |                              |
| `--chart-1` to `--chart-5` | `swatch.series1Mark`, …          |                              |
