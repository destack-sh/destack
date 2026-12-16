import { defineConsts, defineVars } from "@destack/style";

/** The size of the icons inside an element, which rows, tabs and menus set to the theme's. */
export const icons = defineVars({
    /** The icons' font size, 1em of the text around them unless a container sets one. */
    size: "1em",
});

/** The stroke widths of icons, the same for every icon set. */
export const strokes = defineConsts({
    /** The sources' 1.5 on the 24 grid (`@destack/icon` SOURCE_ROOT), scaled to the icon's size. */
    icon: "calc(1em * 1.5 / 24)",
});
