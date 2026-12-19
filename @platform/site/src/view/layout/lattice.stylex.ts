import { measure } from "./measure.stylex";
import { frame } from "@destack/style/frame.stylex";
import { color, stroke } from "@destack/theme/tokens.stylex";
import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { surfaces } from "@destack/theme/surface.stylex";

/** The page's ground, for what covers what scrolls under it. */
export const paper = style.create({
    /** A patch of page over what scrolls under it. */
    patch: {
        backgroundColor: surfaces.ground,
    },
});

/** The inks of text over the bare sky. */
export const ink = style.defineVars({
    /** The quiet text over the bare sky, stronger than muted text so it reads on any sky. */
    quiet: `color-mix(in oklab, ${color.foreground} 76%, transparent)`,
});

/** The twelve-column frame and the rules drawn between its cells. */
export const lattice = style.create({
    /** The site's width on twelve columns, centred over the sky. */
    span: {
        display: "grid",
        gridTemplateColumns: `repeat(${frame.columns}, minmax(0, 1fr))`,
        marginInline: "auto",
        maxWidth: measure.width,
        minWidth: 0,
        position: "relative",
        width: "100%",
    },

    /** A homepage section one screen tall on desktop, its figure filling below its entry. */
    section: {
        gridTemplateRows: { default: "auto minmax(0, 1fr)", [media.maxLg]: "auto" },
        height: { default: measure.section, [media.maxLg]: "auto" },
    },

    /** A band whose cells sit flush against each other. */
    ruled: {
        gap: 0,
    },

    /** A cell of a band, which may shrink below its content. */
    cell: {
        minWidth: 0,
    },

    /** A figure cell of a ruled band, unrendered off screen. */
    figureCell: {
        containIntrinsicSize: "auto 32rem",
        contentVisibility: { default: "auto", ":is([data-near] *)": "visible" },
        display: "grid",
        gap: "0.75rem",
        gridTemplateRows: "minmax(0, 1fr)",
        minHeight: 0,
        paddingBlockEnd: measure.inset,
        // space figures one inset apart and one inset from the section's edge
        paddingInlineEnd: {
            default: `calc(${measure.inset} / 2)`,
            ":last-child": measure.inset,
            [media.maxMd]: measure.inset,
        },
        paddingInlineStart: {
            default: measure.inset,
            ":last-child": `calc(${measure.inset} / 2)`,
            [media.maxMd]: measure.inset,
        },
    },

    /** A section with a dock under its figures: its entry, figures and dock rows. */
    docked: {
        gridTemplateRows: { default: "auto minmax(0, 1fr) auto", [media.maxLg]: "auto" },
    },

    /** The dock's cell across a section's foot, the dock in its middle. */
    dock: {
        display: "flex",
        gridColumn: "1 / -1",
        justifyContent: "center",
        paddingBlockEnd: measure.inset,
    },

    /** A row of cards across the frame, inset like the entries and a gap apart. */
    cards: {
        columnGap: "1rem",
        display: "grid",
        gridColumn: "1 / -1",
        gridTemplateColumns: `repeat(${frame.columns}, minmax(0, 1fr))`,
        paddingBlockEnd: measure.inset,
        paddingInline: { default: measure.inset, [media.maxMd]: 0 },
        rowGap: "1rem",
    },

    /** A solid window on the sky, edge to edge on phones. */
    card: {
        backgroundColor: surfaces.ground,
        borderColor: color.border,
        borderBlockWidth: stroke.border,
        borderInlineWidth: { default: stroke.border, [media.maxMd]: 0 },
        borderRadius: { default: "10px", [media.maxMd]: 0 },
        borderStyle: "solid",
        boxShadow: `0 1px 2px color-mix(in oklab, ${color.foreground} 6%, transparent), 0 12px 32px color-mix(in oklab, ${color.foreground} 6%, transparent)`,
        minWidth: 0,
    },

    /** The open sky between two sheets, which carries the next section's running head. */
    interval: {
        height: "3.5rem",
        position: "relative",
    },
});
