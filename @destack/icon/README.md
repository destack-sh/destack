# @destack/icon

Draw interface icons and emblems.

## Overview

`@destack/icon` is the icon set of Destack: Lucide's names, drawn in our own style, with a filled version of most icons, and an emblem for the objects that stand for apps.
You draw interface icons, brand marks in their colors, and emblems in one style.

1. **Names**: draw and store an icon by its name, such as `bell`, `fill/bell` or `logo/github`.
2. **Sprites**: draw named icons from symbols each page includes once.
3. **Logos and brand icons**: draw a brand's own logo in its official color, or our drawing of it.
4. **Flags**: draw the flag of a country beside its title.
5. **Declared icons**: declare your package's own icon with `defineIcon`.
6. **Emblems**: draw the object that stands for an app on its tile, or for an empty page.

For example, this is how you name a bell that fills when it is on.

```ts
import type { IconName } from "@destack/icon";

// fill the bell when notifications are on
export const icon = (isOn: boolean): IconName => (isOn ? "fill/bell" : "bell");
```

## Reference

### Names

`IconName` names a core or filled icon, a logo, a flag, or a reference to a declared icon.
A name's prefix picks its sheet, whose files hold the common icons and groups of the others.

| Name          | What it draws      | Sheet         |
| ------------- | ------------------ | ------------- |
| `<name>`      | an icon            | `sheet/core/` |
| `fill/<name>` | the icon, filled   | `sheet/fill/` |
| `logo/<name>` | a brand's own logo | `sheet/logo/` |
| `flag/<code>` | a country's flag   | `sheet/flag/` |

#### IconName

`IconName` checks only a name's shape at runtime, so stored schemas stay small.
`IconName.filled` returns a catalog icon's filled name, or undefined when the catalog draws no fill.

```ts
import { IconDrawing, IconName } from "@destack/icon";
import { ICONS } from "@destack/icon/icons";

// refuse a malformed name
export const result = IconName.safeParse("Bell");

// find the bell's filled name
export const filled = IconName.filled("bell");
```

`IconName.isMirrored` reports whether an icon mirrors where text runs right to left, which `Icon` from `@destack/ui` does by itself.
Icons named by a meaning mirror, and icons named by a side stay.

```ts
// mirror a reply, and point a chevron to its side in every language
export const isReplyMirrored = IconName.isMirrored("reply");
export const isChevronMirrored = IconName.isMirrored("chevron-left");
```

#### IconDrawing

`IconDrawing` is an icon's SVG body on the 24 grid, and `IconDrawing.locate` reads a name's sheet and its id there.

```ts
// find the sheet and the symbol of the filled bell
export const located = IconDrawing.locate("fill/bell");
```

#### ICONS

`ICONS` lists every core icon, logo and flag with its categories and search words.

```ts
// find the icons for money
export const money = ICONS.filter((icon) => icon.categories.includes("finance"));
```

### Sprites

A page draws each named icon as `<use href="#icon-<name>">`, the same on the server and in the browser.
`IconSprite` appends each symbol a page draws once, to an `IconSpriteTarget`: the page's stream on a server, its document in a browser.

```ts
import { IconSprite } from "@destack/icon";
import { IconLibrary } from "@destack/icon/library";

// draw a bell, appending its symbol once it loads
const library = new IconLibrary([]);
const symbols: string[] = [];
const sprite = new IconSprite(library, {
    has: () => false,
    append: (symbol) => symbols.push(symbol),
});
export const href = `#${sprite.use("bell")}`;
await library.load("bell");
```

### Logos and brand icons

Name a brand with its logo, `logo/github`, colored by `LOGO_COLORS`.
Use our drawing, `brand-github`, beside other icons, for the brands people often see in menus.

```ts
import { LOGO_COLORS } from "@destack/icon/logo";

// draw the sign-in logo in the brand's color
export const color = LOGO_COLORS["logo/github"];
```

### Flags

Name a flag by its ISO 3166 code, `flag/ch`, or by `eu`, `un`, `xk`, `gb-eng`, `gb-sct` or `gb-wls`.
`FlagName.of` finds the flag of a code in any case, and returns `globe` for a code without one.

```ts
import { FlagName } from "@destack/icon";

// find the flag of a country, and the globe for a region without one
export const flag = FlagName.of("CH");
export const globe = FlagName.of("ap");
```

### Declared icons

`defineIcon` declares an icon for your package from its own `IconDrawing`, the SVG body on the 24 grid.
An `IconSprite` draws it by its reference, and its `IconLibrary` reads the icons of an unknown release once.

```ts
import { IconLibrary } from "@destack/icon/library";
import { defineIcon } from "@destack/icon/declare";
import { describeIcon } from "@destack/icon/inspect";

// declare a bin icon and read its symbol
export const icon = defineIcon({
    name: "bin",
    drawing: { body: '<path d="M5 7h14M7 7l1 13h8l1-13"/>' },
});
export const symbol = new IconLibrary([describeIcon(icon)]).symbol(icon);
```

### Emblems

A person meets an emblem on the tile of an app and on an empty page: one physical object in ink, paper and a color.
An emblem has the name of its icon, so `piggy-bank` names both.

```ts
import { IconLibrary } from "@destack/icon/library";

// load the emblems, then read the piggy bank
const library = new IconLibrary([]);
await library.loadEmblem("piggy-bank");
export const emblem = library.emblem("piggy-bank");
```

#### Emblem

`Emblem.draw` writes the object and its shadow as SVG, and `Emblem.gesture` lists the frames of its one move.
`IconLibrary.emblem` returns a card with the icon for a name that `EMBLEMS` does not list.

```ts
import type { EmblemLook } from "@destack/icon/emblem";

declare const look: EmblemLook;

// draw the object, its ids starting with "bank"
export const layers = emblem?.draw(look, "bank");
```

#### EmblemLook

A drawing contains shapes alone, so an `EmblemLook` changes every emblem the same way.
`Emblem` of [`@destack/ui`](../ui#emblems) has a look for tiles and one for empty pages.

```ts excerpt src/emblem/emblem.ts
export interface EmblemLook {
    /** The colors. */
    readonly colors: EmblemColors;
    /** The width of an edge on the 100 grid, before the weight. */
    readonly edge: number;
    /** The weight of every line, 1 as drawn. */
    readonly weight: number;
    /** How far the shadow falls to the right and down, 0 for one that shows only as it lifts. */
    readonly reach: number;
    /** The share of its own lean that the object keeps, 0 to stand upright. */
    readonly lean: number;
    /** Whether it has details, which need 64 pixels to read. */
    readonly isDetailed: boolean;
}
```

## Examples

### Fill a selected icon

Show an icon's filled version while its item is selected, and its outline otherwise.

```ts
import { IconName } from "@destack/icon";

// fill the icon of a selected tab, where the catalog draws a fill
export const tabIcon = (icon: IconName, isSelected: boolean): IconName =>
    isSelected ? (IconName.filled(icon) ?? icon) : icon;
```

## Conventions

### Drawing icons

Draw each icon like a quick sketch by a good illustrator.
Keep only the lines that make the thing recognisable, like Picasso's bull.

1. Draw the shape most people already know.
2. Cut every line the icon still reads without, and keep every line it needs to read at a glance.
3. Draw it light, calm and simple, with clean curves.
4. Check it at 16 px, next to its siblings.
5. Give siblings the same detail, weight and viewpoint.
6. Build it from the parts of our own icons, never from another set's shapes.

Use the same grid, stroke and shapes for every icon.

| Rule       | Value                                         |
| ---------- | --------------------------------------------- |
| Canvas     | a 24 × 24 viewBox, with 2 of padding          |
| Stroke     | 1.25 px at 16 px, 1.5 px at 24 px             |
| Ends       | flat ends, pointed joins                      |
| Shapes     | circles of radius 8.5, squares of 17          |
| Arrowheads | 6 on arrows, 4 on actions, 3 on marks         |
| Direction  | tools point up to the right, vehicles right   |
| Joins      | ends stop on the center of the line they meet |
| Handles    | capsules on hand tools, single lines on poles |

Mark the parts of a drawing, and the generator fills it.
Arrows and other icons without a body do not have a filled version.

| Attribute           | Meaning                        |
| ------------------- | ------------------------------ |
| `data-fill="body"`  | fill this shape                |
| `data-fill="apart"` | fill this shape, with a gap    |
| `data-fill="cut"`   | cut this shape out of the fill |

Mark a drawing that points along the text, and `Icon` mirrors the drawing where text runs right to left.
An icon built on a marked one mirrors too, and its corner mark stays upright.

| Attribute            | On               | Meaning                                                      |
| -------------------- | ---------------- | ------------------------------------------------------------ |
| `data-mirrored=""`   | the root element | mirror this icon, such as a reply arrow or a list            |
| `data-upright="5.5"` | a shape          | turn this shape back around this x, such as a digit or check |

### Drawing brand icons

Draw a brand icon from the brand's logo, and keep the logo itself unchanged.

1. Start from the brand's logo.
2. Reduce a dense logo to a few single lines.
3. Draw only brands people often see in menus, whose drawing reads without a name.
4. Take a brand's symbol over its name for the logo.

### Choosing an icon or an emblem

An icon shows what something does, and an emblem shows a thing that has a name, such as an app.

| What you show                             | Use                         |
| ----------------------------------------- | --------------------------- |
| a button, menu, list row, field or status | an icon                     |
| an app or a space                         | an emblem on a tile         |
| an empty page                             | an emblem without a tile    |
| a browser tab                             | an icon on the app's color  |
| a person                                  | their photo or their animal |
| a company                                 | its logo                    |
| a page of Destack, such as a sign-in      | the planet                  |

### Choosing a color

The `color` of a package fills its tile and draws its empty pages.
Choose it by what a person does with the package.

| Color    | What a person does             | Example    |
| -------- | ------------------------------ | ---------- |
| `orange` | uses Destack itself            | Home       |
| `yellow` | writes and learns              | Pages      |
| `green`  | gets things done               | Tasks      |
| `blue`   | connects to people and systems | Mail       |
| `red`    | plans time                     | Calendar   |
| `purple` | makes things                   | Canvas     |
| `cyan`   | watches and finds things       | Inbox      |
| `brown`  | handles money and goods        | Finance    |
| `pink`   | cooks, plays and rests         | a cookbook |
| `gray`   | sets up and stores things      | Settings   |

### Drawing emblems

Draw the version of an object that most people already know, and leave the space around it empty.

1. Choose an object you can touch, and name it after the object: `piggy-bank`, not `finance`.
2. Draw it on a box of 100 × 100, as large as its siblings.
3. Fill one or two shapes with `hue`, and the others with `paper`.
4. Move the `light` of one shape aside, which leaves its dark side: 18% of the shape's width, or 10% where small marks stand there.
5. Mark a line that is too thin for a tile with `isDetail`.
6. Mark a line beside the object with `isLoose`, which draws it in the color of the shadow.
7. Give it one `gesture` that the object makes in life, such as a lid that opens.
8. Check it on a tile at 40 px and on a page at 80 px, in light and dark.

### Drawing flags

Draw a flag from the shapes a reader knows it by, on a box of 21 × 15.

1. Use the family's colors, such as one red for every red.
2. Build it from the family's stripes, stars, shields and other shared shapes.
3. Reduce arms to a few shapes that read at 16 px.
4. Draw the flag the United Nations uses, else the one the territory's own authorities use.
5. Draw the flag a territory flies where it has none of its own, such as France's for Réunion.
6. Show a flag beside a country or a region, and never for a language.

### Adding icons

Draw new icons as SVG files, and write variants as rules on their base icon.

| Icon     | File                                                                                                | Example                   |
| -------- | --------------------------------------------------------------------------------------------------- | ------------------------- |
| icon     | `src/core/drawing/<name>.svg`                                                                       | `bell.svg`                |
| variant  | `src/core/rule/rule.ts`                                                                             | `bell-off`                |
| category | `src/core/catalog/catalog.ts`                                                                       | `bell` in `notifications` |
| brand    | `src/core/drawing/brand-<name>.svg`, `src/core/vendor/brand/<name>.svg`, `src/core/catalog/logo.ts` | `brand-github`            |
| emblem   | `src/emblem/drawing/<name>.ts`, `src/emblem/catalog.ts`                                             | `calendar.ts`             |
| flag     | `src/flag/rule/`, `src/flag/catalog/alias.ts`                                                       | `ch` in `cross.ts`        |

Add variants for things people act on, and put the license of each vendored mark beside it.
Then generate the sheets and names, with the directories of the apps for their common icons, and run the tests.

```sh
bun run src/icon/generate.ts
just test @destack/icon
```

## Comparison

### Lucide

Icons use the names of the current Lucide release, else a plain noun such as `kangaroo`, or `<noun>-<mark>` for a variant.
The drawings are our own: early Macintosh icons, redrawn with clean, light lines.

| Lucide          | `@destack/icon`   | Difference                  |
| --------------- | ----------------- | --------------------------- |
| its own shapes  | our own drawings  | one style across the set    |
| stroke of 2     | stroke of 1.5     | lighter lines               |
| outline only    | outline and fill  | most icons also filled      |
| each icon drawn | variants as rules | a fix reaches every variant |
