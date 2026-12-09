# @destack/theme

Theme views with a page, an accent and ten hues, solved for contrast in light and dark.

## Overview

`@destack/theme/tokens.stylex` is shadcn/ui's neutral roles and ten hues as StyleX constants, and `defineTheme` fills them in with Radix Themes' radius and scaling.

1. **Themes**: declare a theme from a few seeds with `defineTheme`, or take a built-in one such as `destackTheme`.
2. **Display**: compute a theme's custom properties for a person's `Display` with `Theme.variables`.
3. **Tokens**: style views by role and meaning with `color`, `swatch`, `space` and the other constants of `tokens.stylex`.
4. **Styles**: share text styles, control states and overlay transitions with `text`, `state` and `transition`.
5. **Contrast**: check that every role reads on its ground with `Theme.requireContrast`.

For example, this is how you declare a theme, display it in dark, style a card with its tokens, and check its contrast.

```ts
import * as style from "@destack/style";
import { DEFAULT_DISPLAY } from "@destack/theme";
import { defineTheme } from "@destack/theme/declare";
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
    card: { backgroundColor: color.card, color: color.foreground, padding: space[4] },
    tag: { backgroundColor: swatch.accentTint, color: swatch.accentTintText },
});
export const card = style.attrs(styles.card);
export const tag = style.attrs(text.xs, styles.tag);

// throw where a role reads below its floor
harbour.requireContrast();
```

## Reference

### Themes

`defineTheme` declares a theme from seeds, and every field but `name` is optional.

| Field        | What it sets                                                                           |
| ------------ | -------------------------------------------------------------------------------------- |
| `base`       | the seed of surfaces, text and lines, slate by default                                 |
| `accent`     | the seed of primary actions, checked controls, focus and the first series              |
| `ground`     | the page, text and quiet fills by day and by night                                     |
| `hues`       | the seeds of the ten hues, Destack's for each one left out                             |
| `radius`     | the corner treatment, `medium` by default                                              |
| `scaling`    | the interface scale, `100%` by default                                                 |
| `density`    | the density a person's own density setting overrides, `regular` by default             |
| `fonts`      | the font stacks of interface and code text                                             |
| `text`       | the text styles the theme changes, such as lighter headings                            |
| `roles`      | the roles the theme replaces with a palette's tone or explicit colors                  |
| `components` | the defaults the theme gives components' declared properties, such as an icon's weight |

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

| Field        | What it sets                                               |
| ------------ | ---------------------------------------------------------- |
| `appearance` | `light`, `dark`, or `system` for the device's              |
| `textSize`   | the size of text                                           |
| `density`    | the spacing of controls, or `null`                         |
| `contrast`   | a level from `0` to `1`, or `system` for the device's      |
| `motion`     | `full`, `reduced`, or `system` for the device's            |
| `accent`     | a hue or a color in place of the theme's accent, or `null` |
| `typeface`   | the interface typeface, or `null`                          |

### Tokens

`tokens.stylex` exports each kind of token as StyleX constants, such as `color`, `swatch` and `space`.

```ts
import * as style from "@destack/style";
import { color, radius, space, swatch } from "@destack/theme/tokens.stylex";

// style a card and its tag
export const styles = style.create({
    card: { backgroundColor: color.card, borderRadius: radius[2], padding: space[4] },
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

```ts
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { color } from "@destack/theme/tokens.stylex";

// style by role
export const styles = style.create({
    page: { backgroundColor: color.background, color: color.foreground },
    card: { backgroundColor: color.card, borderColor: color.border },
    caption: { color: color.mutedForeground },
});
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
    accent: "blue", // the theme's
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
    density: "compact", // Radix Themes has none
});
```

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
