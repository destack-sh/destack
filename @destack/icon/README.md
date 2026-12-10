# @destack/icon

Draw interface icons and app icons.

## Overview

`@destack/icon` is an icon set with Lucide's names, drawn in one style.
Most icons also come filled, brands come with their own marks and colors, and each app has its own icon.

1. **Drawings**: import an icon's `IconDrawing` from `core`, `fill` or `app`.
2. **Names**: store an icon by its name, and check it with `IconName`.
3. **Brand icons**: draw a brand's mark, in its official color if you like.
4. **Declared icons**: declare your package's own icon with `defineIcon`.

For example, this is how you draw a bell that fills when it is on.

```ts
import bell from "@destack/icon/core/bell";
import bellFilled from "@destack/icon/fill/bell";

// fill the bell when notifications are on
export const drawing = (isOn: boolean) => (isOn ? bellFilled : bell);
```

## Reference

### Drawings

An `IconDrawing` is the SVG body of an icon.
Each icon is its own module, so a page loads only the icons it uses.

| Module                      | What it holds    | Example              |
| --------------------------- | ---------------- | -------------------- |
| `@destack/icon/core/<name>` | an icon          | `core/calendar-plus` |
| `@destack/icon/fill/<name>` | the icon, filled | `fill/calendar-plus` |
| `@destack/icon/app/<name>`  | an app's icon    | `app/calendar`       |

### Names

`IconName` accepts the name of a core icon, an app icon such as `{ app: "tasks" }`, or a reference to a declared icon.
`ICONS` lists every core icon with its categories and search words.

```ts
import { IconName } from "@destack/icon";
import { ICONS } from "@destack/icon/icons";

// refuse a name with no icon
export const result = IconName.safeParse("book-closed-shut");

// find the icons for money
export const money = ICONS.filter((icon) => icon.categories.includes("finance"));
```

### Brand icons

A brand icon is a core icon with Simple Icons' name, such as `brand-github`, and its filled version is the brand's own mark.
`BRAND_COLORS` gives each brand its official color, which you set as the text color around the icon.

```ts
import { BRAND_COLORS } from "@destack/icon/icons";

// draw the sign-in mark in the brand's color
export const color = BRAND_COLORS["brand-github"];
```

### Declared icons

`defineIcon` declares an icon for your package.
An `IconLibrary` draws it by its reference.

```ts
import { IconLibrary } from "@destack/icon";
import bin from "@destack/icon/core/trash";
import { defineIcon } from "@destack/icon/declare";
import { describeIcon } from "@destack/icon/inspect";

// declare a bin icon and draw it
export const icon = defineIcon({ name: "bin", drawing: bin });
export const drawing = new IconLibrary([describeIcon(icon)]).get(icon);
```

## Conventions

### Drawing icons

Draw each icon like a quick sketch by a good illustrator.
Keep only the lines that make the thing recognisable, like Picasso's bull.

1. Draw the shape most people already know.
2. Cut every line the icon still reads without.
3. Draw it light, calm and simple, with clean curves.
4. Check it at 16 px, next to its siblings.
5. Give siblings the same detail, weight and viewpoint.

Use the same grid, stroke and shapes for every icon.

| Rule       | Value                                       |
| ---------- | ------------------------------------------- |
| Canvas     | a 24 × 24 viewBox, with 2 of padding        |
| Stroke     | 1.25 px at 16 px, 1.5 px at 24 px           |
| Ends       | flat ends, pointed joins                    |
| Shapes     | circles of radius 8.5, squares of 17        |
| Arrowheads | 6 on arrows, 4 on actions, 3 on marks       |
| Direction  | tools point up to the right, vehicles right |

Mark the parts of a drawing, and the generator fills it.
Arrows and other icons without a body have no filled version.

| Attribute           | Meaning                        |
| ------------------- | ------------------------------ |
| `data-fill="body"`  | fill this shape                |
| `data-fill="apart"` | fill this shape, with a gap    |
| `data-fill="cut"`   | cut this shape out of the fill |

### Drawing brand icons

Draw a brand's outline from its own mark, and keep the mark itself as the filled version.

1. Start from the mark's outline in an open set, such as Tabler's, where one exists.
2. Reduce a dense mark to a few single lines.
3. Draw a wordmark-only brand as its letter in a rounded tile.
4. Keep the mark unchanged, apart from fitting it inside the padding.

### Drawing app icons

Draw an app icon with more character than a core icon.

1. Draw the object itself, not a box around it.
2. Add one fun detail, such as smoke from a chimney.
3. Fill one shape.
4. Tilt loose things, such as letters, by 4°.

### Adding icons

Draw new icons as SVG files, and write variants as rules on their base icon.
A fix to a base icon then fixes its variants too.

| Icon     | File                                                                                                 | Example                   |
| -------- | ---------------------------------------------------------------------------------------------------- | ------------------------- |
| icon     | `src/core/drawing/<name>.svg`                                                                        | `bell.svg`                |
| variant  | `src/core/rule/rule.ts`                                                                              | `bell-off`                |
| category | `src/core/catalog/catalog.ts`                                                                        | `bell` in `notifications` |
| brand    | `src/core/drawing/brand-<name>.svg`, `src/core/vendor/brand/<name>.svg`, `src/core/catalog/brand.ts` | `brand-github`            |
| app icon | `src/app/drawing/<name>.svg`                                                                         | `calendar.svg`            |

Add variants for things people act on, and keep each vendored mark's license beside it.
Then generate the modules and run the tests.

```sh
bun run src/icon/generate.ts
just test @destack/icon
```

## Comparison

### Lucide

Icons use Lucide's names and shapes.

| Lucide          | `@destack/icon`   | Difference                   |
| --------------- | ----------------- | ---------------------------- |
| stroke of 2     | stroke of 1.5     | Lighter lines.               |
| outline only    | outline and fill  | Most icons also come filled. |
| each icon drawn | variants as rules | A fix reaches every variant. |
