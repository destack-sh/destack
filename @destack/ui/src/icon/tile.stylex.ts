import { defineConsts, defineVars } from "@destack/style";
import { color, swatch } from "@destack/theme/tokens.stylex";

/** The colors of the square behind an icon. */
export const tile = defineVars({
    /** The color of the square. */
    ground: color.card,
    /** The color of the icon. */
    glyph: color.foreground,
    /** The color of the hairline around the square. */
    ring: color.border,
    /** The hue behind an emblem. */
    hue: swatch.graySeed,
});

/** The colors of the edge around a tile. */
export const edges = defineConsts({
    /** A dark hairline around a picture or a filled square. */
    filled: "color-mix(in oklab, black 12%, transparent)",
});
