import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import {
    color,
    icon,
    motion,
    radius,
    size,
    space,
    stroke,
    swatch,
    weight,
} from "../token/tokens.stylex.ts";
import { edge } from "./edge.stylex.ts";

/** A button short of room, which shows its icon and clips its words. */
const COMPACT = ":is([data-compact])";

/** Any button of a row that aligns its icons and words with both edges. */
const START = ":is([data-edge=both] > *)";

/** The last button of a row that aligns with its end, or any of one that aligns with both. */
const END = ":is([data-edge=end] > :nth-last-child(1 of :not([popover])), [data-edge=both] > *)";

/** The look every button shares, after shadcn/ui. */
export const button = style.create({
    /** A button's box: its icon and words in a row, at the control radius. */
    base: {
        display: "inline-flex",
        flexShrink: 0,
        verticalAlign: "middle",
        alignItems: "center",
        justifyContent: { default: "center", [COMPACT]: "flex-start" },
        overflowX: { default: null, [COMPACT]: "clip" },
        // hide the clipped label
        gap: { default: space[2], [COMPACT]: size[3] },
        borderWidth: stroke.border,
        borderColor: "transparent",
        borderRadius: radius[3],
        fontWeight: weight.medium,
        whiteSpace: "nowrap",
        transitionProperty:
            "color, background-color, border-color, outline-color, opacity, transform",
        transitionDuration: motion.durationShort,
        transitionTimingFunction: motion.easingStandard,
        // move the padding past the row's edge
        marginInlineStart: { default: null, [START]: edge.outset },
        marginInlineEnd: { default: null, [END]: edge.outset },
    },
    /** A round button, such as a lone send icon. */
    round: {
        borderRadius: radius.full,
    },
    /** A link set in the line it sits in, as text. */
    flush: {
        height: "auto",
        paddingInline: 0,
        [edge.outset]: "0px",
        verticalAlign: "baseline",
        justifyContent: "flex-start",
    },
});

/** The colors of each variant. */
export const buttonColors = style.create({
    default: {
        backgroundColor: {
            default: swatch.accentSolid,
            ":hover": {
                default: null,
                [media.hover]: `color-mix(in oklab, ${swatch.accentSolid} 90%, transparent)`,
            },
        },
        color: swatch.accentLabel,
        // draw keys and quiet words in the label's own ink
        [color.mutedForeground]: "currentColor",
        [color.selected]: "color-mix(in oklab, currentColor 20%, transparent)",
    },
    destructive: {
        backgroundColor: {
            default: swatch.destructiveSolid,
            ":hover": {
                default: null,
                [media.hover]: `color-mix(in oklab, ${swatch.destructiveSolid} 90%, transparent)`,
            },
        },
        color: swatch.destructiveLabel,
        // draw keys and quiet words in the label's own ink
        [color.mutedForeground]: "currentColor",
        [color.selected]: "color-mix(in oklab, currentColor 20%, transparent)",
        outlineColor: `color-mix(in oklab, ${swatch.destructiveSolid} 40%, transparent)`,
    },
    outline: {
        color: color.foreground,
        fontWeight: weight.regular,
        borderColor: color.input,
    },
    secondary: {
        backgroundColor: {
            default: color.muted,
            ":hover": {
                default: null,
                [media.hover]: `color-mix(in oklab, ${color.muted} 80%, transparent)`,
            },
        },
        color: color.foreground,
        fontWeight: weight.regular,
    },
    ghost: {
        color: color.foreground,
        fontWeight: weight.regular,
    },
    quiet: {
        color: color.mutedForeground,
        fontWeight: weight.regular,
    },
    link: {
        backgroundColor: "transparent",
        color: swatch.accentText,
        textDecoration: {
            default: "none",
            ":hover": { default: null, [media.hover]: "underline" },
        },
        textUnderlineOffset: "0.25em",
    },
});

/** The height, padding and outset of each size, the border counted inside the padding. */
export const buttonSizes = style.create({
    sm: {
        width: { default: null, [COMPACT]: size[1] },
        height: size[1],
        paddingInline: {
            default: `calc(${space.controlSm} - ${stroke.border})`,
            [COMPACT]: `calc((${size[1]} - ${icon.base}) / 2 - ${stroke.border})`,
        },
        [edge.outset]: `calc(-1 * ${space.controlSm})`,
    },
    default: {
        width: { default: null, [COMPACT]: size[2] },
        height: size[2],
        paddingInline: {
            default: `calc(${space.controlBase} - ${stroke.border})`,
            [COMPACT]: `calc((${size[2]} - ${icon.base}) / 2 - ${stroke.border})`,
        },
        [edge.outset]: `calc(-1 * ${space.controlBase})`,
    },
    lg: {
        width: { default: null, [COMPACT]: size[3] },
        height: size[3],
        paddingInline: {
            default: `calc(${space.controlLg} - ${stroke.border})`,
            [COMPACT]: `calc((${size[3]} - ${icon.base}) / 2 - ${stroke.border})`,
        },
        [edge.outset]: `calc(-1 * ${space.controlLg})`,
    },
});

/** The square of each size, for a button showing only its icon. */
export const buttonSquares = style.create({
    sm: {
        width: size[1],
        height: size[1],
        paddingInline: 0,
        [edge.outset]: `calc((${icon.base} - ${size[1]}) / 2)`,
    },
    default: {
        width: size[2],
        height: size[2],
        paddingInline: 0,
        [edge.outset]: `calc((${icon.base} - ${size[2]}) / 2)`,
    },
    lg: {
        width: size[3],
        height: size[3],
        paddingInline: 0,
        [edge.outset]: `calc((${icon.base} - ${size[3]}) / 2)`,
    },
});
