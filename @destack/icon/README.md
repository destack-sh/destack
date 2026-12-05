# @destack/icon

Name Phosphor icons and packages' own icons, and store their drawings, each loaded only where it is used.

## Overview

`@destack/icon` is Phosphor's icons as data after `@phosphor-icons/core`, and the icons packages declare beside them.
Declarations validate icons against it, and `@destack/ui` draws them.

1. **Names**: validate an icon in a declaration with `IconName`, a Phosphor name or an `IconReference`.
2. **Drawings**: load a Phosphor icon's `IconDrawing` by name with `IconDrawing.load`.
3. **Declared icons**: declare a package's own icon with `defineIcon`, and draw it from an `IconLibrary`.
4. **Catalog**: list every Phosphor icon with its categories and search words with `ICONS`.

For example, this is how you validate an icon, load its drawing, declare an icon and find the icons about money.

```ts
import { IconDrawing, PhosphorIconName } from "@destack/icon";
import { defineIcon } from "@destack/icon/declare";
import { ICONS } from "@destack/icon/icons";

// validate the icon a type declares, and load its drawing on first use
const name = PhosphorIconName.parse("book-open");
export const drawing = await IconDrawing.load(name);

// declare the package's own icon from that drawing
export const book = defineIcon({ name: "book", weights: drawing });

// find the icons a picker shows for money
export const money = ICONS.filter((icon) =>
    icon.categories.some((category) => category === "finances"),
);
```

## Reference

### Names

`IconName` takes a Phosphor icon's name, or a reference to an icon a package declares.

```ts
import { IconName } from "@destack/icon";

// refuse a name Phosphor has no icon for
export const result = IconName.safeParse("book-closed-shut");
```

Each form has its own schema.

| Schema             | Value                                     | Example                                     |
| ------------------ | ----------------------------------------- | ------------------------------------------- |
| `PhosphorIconName` | a Phosphor icon's name                    | `"book-open"`                               |
| `IconReference`    | a package's icon, by its package and name | `{ package: tasks, name: "priority-high" }` |
| `IconName`         | either of the two                         |                                             |

### Drawings

`IconDrawing` is one icon's SVG body in each `IconWeight`, such as `"bold"`.
Each Phosphor icon has its own module, `@destack/icon/phosphor/<name>`.

```ts
import type { IconDrawing } from "@destack/icon";
import trash from "@destack/icon/phosphor/trash";

// read the trash icon's bold body
const drawing: IconDrawing = trash;
export const bold = drawing.bold;
```

### Declared icons

`defineIcon` declares an icon of the calling package, and the declaration is its own `IconReference`.
An `IconLibrary` holds the icons a page's packages declare, and draws a reference or fails loudly.

```ts
import { IconLibrary } from "@destack/icon";
import { defineIcon } from "@destack/icon/declare";
import { describeIcon } from "@destack/icon/inspect";
import trash from "@destack/icon/phosphor/trash";

// declare a bin icon, then draw it by its reference
export const bin = defineIcon({ name: "bin", weights: trash });
const library = new IconLibrary([describeIcon(bin)]);
export const regular = library.get(bin).regular;
```

### Catalog

`ICONS` from `@destack/icon/icons` lists every Phosphor icon in name order.

```ts
import { ICONS } from "@destack/icon/icons";

// find the icons a person's word matches
export const found = ICONS.filter((icon) => icon.tags.some((tag) => tag === "savings"));
```

## Comparison

### Iconify

Iconify names an icon by a `prefix:name` string and ships each set as one JSON file, while `@destack/icon` names a package's icon by an `IconReference`.

| Iconify              | `@destack/icon`            | Difference                                       |
| -------------------- | -------------------------- | ------------------------------------------------ |
| `"mdi:home"`         | `{ package, name }`        | The package is the declaring package, by its id. |
| one body per icon    | an `IconDrawing` per icon  | Each icon has a body in each of the six weights. |
| a set loaded at once | a module per Phosphor icon | A page loads only the icons it draws.            |
