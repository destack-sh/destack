import { defineConsts, defineVars } from "@destack/style";

/** The size, gap and weight of the icons inside an element, which rows, menus and tiles set. */
export const icons = defineVars({
    /** The icons' font size, 1em of the text around them unless a container sets one. */
    size: "1em",
    /** The room between a value's icon and its text, 4px unless a container sets one. */
    gap: "4px",
    /** The icons' stroke width on the 24 grid, the sources' 1.5 (`@destack/icon` SOURCE_ROOT). */
    weight: "1.5",
});

/** The stroke widths icons take on the 24 grid where a container sets one. */
export const weights = defineConsts({
    /** A drawing on a filled tile: a step above the sources' 1.5, as glyphs on shapes take. */
    tile: "1.75",
});
