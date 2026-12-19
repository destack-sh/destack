import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { color, radius, shadow, stroke } from "../token/tokens.stylex.ts";
import { surfaces } from "./surface.stylex.ts";

/** The surfaces every component draws the same way, after shadcn/ui. */
export const surface = style.create({
    /** A track recessed into whatever it lies on, a card, a page or glass, as segments sit in. */
    track: {
        borderRadius: radius[3],
        backgroundColor: `color-mix(in oklab, ${color.foreground} 7%, transparent)`,
    },
    /** The chosen segment of a track, lifted: a card in light, a lighter step in dark. */
    segment: {
        borderRadius: radius[2],
        backgroundColor: {
            default: `light-dark(${color.card}, color-mix(in oklab, ${color.foreground} 12%, ${color.card}))`,
            [media.forcedColors]: "Highlight",
        },
        boxShadow: `0px 1px 2px 0px ${shadow.cast}`,
    },
    /** A layer over the page, such as a menu, a popover or a dialog. */
    overlay: {
        borderStyle: "solid",
        borderWidth: stroke.border,
        borderColor: color.border,
        borderRadius: radius[4],
        backgroundColor: color.popover,
        // draw rings and gaps in the popover color
        [surfaces.ground]: color.popover,
        color: color.foreground,
        boxShadow: shadow.overlay,
    },
    /** A floating control or navigation bar of frosted glass, over content or a sky. */
    glass: {
        backdropFilter: "blur(32px) saturate(1.7)",
        backgroundColor: `color-mix(in oklab, ${color.background} 82%, transparent)`,
        // catch light from the top left, as a sheen on curved glass
        backgroundImage: `radial-gradient(140% 90% at 0% 0%, light-dark(color-mix(in oklab, white 50%, transparent), color-mix(in oklab, white 6%, transparent)), transparent 55%)`,
        borderColor: `color-mix(in oklab, ${color.foreground} 7%, transparent)`,
        borderRadius: radius[6],
        borderStyle: "solid",
        borderWidth: stroke.border,
        // polish the rim, gather light along the edges, then lift the pane a little off what is behind it
        boxShadow: [
            `inset 0 1px 0 light-dark(color-mix(in oklab, white 95%, transparent), color-mix(in oklab, white 18%, transparent))`,
            `inset 0 0 0 1px light-dark(color-mix(in oklab, white 40%, transparent), color-mix(in oklab, white 5%, transparent))`,
            `inset 0 0 24px light-dark(color-mix(in oklab, white 35%, transparent), color-mix(in oklab, white 3%, transparent))`,
            `0 1px 1px color-mix(in oklab, ${color.foreground} 5%, transparent)`,
            `0 8px 24px -12px color-mix(in oklab, ${color.foreground} 14%, transparent)`,
        ].join(", "),
        color: color.foreground,
    },
});
