import { defineVars } from "@destack/style";
import { color } from "../token/tokens.stylex.ts";

/** The colors that follow the surface content sits on, which each surface sets. */
export const surfaces = defineVars({
    /** The color under content, which rings and gaps draw in to cut a mark from its neighbour. */
    ground: color.background,
});
