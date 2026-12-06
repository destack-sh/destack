import * as style from "@destack/style";
import { color, radius, shadow, stroke } from "../token/tokens.stylex.ts";

/** The surfaces every component draws the same way, after shadcn/ui. */
export const surface = style.create({
    /** A layer over the page, such as a menu, a popover or a dialog. */
    overlay: {
        borderStyle: "solid",
        borderWidth: stroke.border,
        borderColor: color.border,
        borderRadius: radius[4],
        backgroundColor: color.popover,
        color: color.foreground,
        boxShadow: shadow.overlay,
    },
});
