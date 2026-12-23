import { defineVars } from "@destack/style";
import { stroke } from "@destack/theme/tokens.stylex";

/** The lines around a shell's content. */
export const outline = defineVars({
    /** The width of the one above, zero on a phone, whose screen edges the content. */
    top: stroke.border,
});
