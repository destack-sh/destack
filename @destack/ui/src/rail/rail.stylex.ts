import { defineVars } from "@destack/style";
import { color } from "@destack/theme/tokens.stylex";

/** The colors of a rail's tile, a card's unless its app's color fills it. */
export const tile = defineVars({
    /** The color the tile stands in. */
    ground: color.card,
    /** The color of the tile's glyph. */
    glyph: color.foreground,
    /** The color of the hairline around the tile. */
    ring: color.border,
});
