import { defineVars } from "@destack/style";
import { radius, size } from "@destack/theme/tokens.stylex";

/** The measures of the tiles in an element, which a grid of tiles sets. */
export const tiles = defineVars({
    /** The width and height of a tile's media. */
    size: size[4],
    /** The corners of a tile's media. */
    radius: radius[6],
});
