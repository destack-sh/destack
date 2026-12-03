# @destack/icon

Name Phosphor icons and store their SVG bodies, each one loaded only where it is used.

## Overview

`@destack/icon` is Phosphor's icons as data after `@phosphor-icons/core`: their names, their catalog and one module of SVG bodies per icon.
Declarations validate icon names against it, and `@destack/ui` draws the icons.

1. **Names**: validate an icon's name in a declaration with `IconName`.
2. **Bodies**: load an icon's SVG bodies by name with `IconBodies.load`, or import one icon's module.
3. **Catalog**: list every icon with its categories and search words with `ICONS`, for pickers.

For example, this is how you validate a declared icon, load its bodies, and find the icons about money.

```ts
import { IconBodies, IconName } from "@destack/icon";
import { ICONS } from "@destack/icon/icons";

// validate the icon a type declares, and load its bodies on first use
const name = IconName.parse("book-open");
export const bodies = await IconBodies.load(name);

// find the icons a picker shows for money
export const money = ICONS.filter((icon) =>
    icon.categories.some((category) => category === "finances"),
);
```

## Reference

### Names

`IconName` is the schema and type of a Phosphor icon's name, such as `book-open`.

```ts
import { IconName } from "@destack/icon";

// refuse a name Phosphor has no icon for
export const result = IconName.safeParse("book-closed-shut");
```

### Bodies

`IconBodies` is one icon's SVG body in each `IconWeight`, such as `"bold"`.
Each icon has its own module, `@destack/icon/phosphor/<name>`.

```ts
import type { IconBodies } from "@destack/icon";
import trash from "@destack/icon/phosphor/trash";

// read the trash icon's bold body
const bodies: IconBodies = trash;
export const bold = bodies.bold;
```

### Catalog

`ICONS` from `@destack/icon/icons` lists every icon in name order.

```ts
import { ICONS } from "@destack/icon/icons";

// find the icons a person's word matches
export const found = ICONS.filter((icon) => icon.tags.some((tag) => tag === "savings"));
```
