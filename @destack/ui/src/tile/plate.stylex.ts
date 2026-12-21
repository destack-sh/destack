import { defineConsts, defineVars } from "@destack/style";
import { color } from "@destack/theme/tokens.stylex";

/** The colors of a plate an icon stands on, a card's unless its app's color fills it. */
export const plate = defineVars({
    /** The color the plate stands in. */
    ground: color.card,
    /** The color of the plate's glyph. */
    glyph: color.foreground,
    /** The color of the hairline around the plate. */
    ring: color.border,
});

/** The colors of the edge around a plate. */
export const edges = defineConsts({
    /** A dark hairline around a picture or a filled plate. */
    filled: "color-mix(in oklab, black 12%, transparent)",
});
