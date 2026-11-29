import { measure } from "./measure.stylex";
import { frame } from "@destack/style/frame.stylex";
import { color, font, stroke, swatch } from "@destack/theme/tokens.stylex";
import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { screen } from "./screen.stylex";

/** The rule colour: a faint, opaque tint of the text, so rules that cross or overlap stay even. */
const RULE = `color-mix(in srgb, ${color.foreground} 10%, ${color.background})`;

/** The ink of the rails, the graticule's meridians, as faint as the rules. */
const RAIL_INK = `color-mix(in srgb, ${color.foreground} 12%, ${color.background})`;

/** A rail as a line of a star chart's graticule, solid down the page. */
const CHAIN = `linear-gradient(${RAIL_INK}, ${RAIL_INK})`;

/** The two hairlines edging a band, eight pixels apart, the band's height. */
const BAND_EDGES = `linear-gradient(to bottom, ${RULE} 0 1px, transparent 0 7px, ${RULE} 0 8px, transparent 0)`;

/** The ink of a star's arms where two graticule lines cross. */
const MARK_INK = `color-mix(in srgb, ${color.foreground} 45%, ${color.background})`;

/** The ink of a star's core: the signal orange. */
const STAR_INK = swatch.accentSolid;

/** The length of each arm pair of a crossing mark, odd so it centres on a hairline. */
const MARK = "13px";

/** How far an interval overlaps its neighbours, half a mark less half a hairline. */
const EDGE = "6px";

/** The sizes of the margins' three star tiles, uneven so their stars never line up. */
const STAR_TILES = "97px 97px, 167px 113px, 389px 271px";

/** The ink of a ruler's ticks along a running head's top rule. */
const TICK_INK = `color-mix(in srgb, ${color.foreground} 22%, ${color.background})`;

/** A chart's coordinate ticks across the frame, one per column. */
const TICKS = `repeating-linear-gradient(to right, ${TICK_INK} 0 ${stroke.border}, transparent 0 calc(${measure.width} / ${frame.columns}))`;

/** The blank gap that closes a section before the next one's running head. */
const GAP = "6rem";

/** The height of the band that carries a section's running head. */
const BAND = "2.5rem";

/** The ink of the margins' stars, a little stronger than the rules so single stars still read. */
const STAR_FIELD_INK = `color-mix(in srgb, ${color.foreground} 22%, ${color.background})`;

/** The star field of the page margins: a star in each of three tiles, the last one orange. */
const STAR_FIELD = [
    `radial-gradient(circle at 23px 61px, ${STAR_FIELD_INK} 0.8px, transparent 1.3px)`,
    `radial-gradient(circle at 131px 17px, ${STAR_FIELD_INK} 1.1px, transparent 1.6px)`,
    `radial-gradient(circle at 74px 149px, color-mix(in srgb, ${swatch.accentSolid} 70%, transparent) 1px, transparent 1.6px)`,
].join(", ");

/** A row of crossing marks' horizontal arms, one centred on each rail. */
const MARK_ARMS = `linear-gradient(to right, ${MARK_INK} ${MARK}, transparent 0 calc(100% - ${MARK}), ${MARK_INK} 0)`;

/** A row of crossing marks' vertical arms, one on each rail. */
const MARK_STEMS = `linear-gradient(to right, ${MARK_INK} ${stroke.border}, transparent 0 calc(100% - ${stroke.border}), ${MARK_INK} 0)`;

/** A star's core where its arms cross on the left rail, with a faint halo. */
const CORE_START = `radial-gradient(circle at calc(${MARK} / 2) 50%, ${STAR_INK} 1.5px, color-mix(in srgb, ${STAR_INK} 25%, transparent) 2.5px, transparent 5px)`;

/** The star's core on the right rail. */
const CORE_END = `radial-gradient(circle at calc(100% - ${MARK} / 2) 50%, ${STAR_INK} 1.5px, color-mix(in srgb, ${STAR_INK} 25%, transparent) 2.5px, transparent 5px)`;

/** The width of a row of crossing marks' arms, reaching half an arm past each rail. */
const ARMS_WIDTH = `calc(${measure.width} + ${MARK} - ${stroke.border})`;

/** The width of each margin beside the frame. */
const MARGIN = `calc((100% - ${measure.width}) / 2)`;

/** A margin of the star field beside the frame, under the page's content, tiled from the rails. */
const margin = {
    backgroundImage: STAR_FIELD,
    backgroundSize: STAR_TILES,
    bottom: 0,
    content: '""',
    pointerEvents: "none",
    position: "absolute",
    top: 0,
    width: MARGIN,
    zIndex: -1,
} as const;

/** The page under every site page: its ground, and the star field in the margins. */
export const paper = style.create({
    /** The page's ground. */
    ground: {
        backgroundColor: color.background,
        "::before": { ...margin, backgroundPosition: "right top", left: 0 },
        "::after": { ...margin, backgroundPosition: "left top", right: 0 },
    },

    /** A patch of page over what scrolls under it. */
    patch: {
        backgroundColor: color.background,
    },
});

/** The colours lattice cells paint, which a band such as the sky sets for its own cells. */
export const surface = style.defineVars({
    /** The colour a cell paints over the rules. */
    cell: color.background,
});

/** The rules other site styles draw: the hairline colour, the band and the stave. */
export const rule = style.defineConsts({
    /** The colour of every grid rule. */
    color: "color-mix(in srgb, var(--destack-color-foreground) 10%, var(--destack-color-background))",
    /** A heavy rule as a faint strip, drawn across the band's height. */
    band: "linear-gradient(color-mix(in srgb, var(--destack-color-foreground) 5%, transparent), color-mix(in srgb, var(--destack-color-foreground) 5%, transparent))",
    /** The height of a band. */
    bandHeight: "8px",
    /** A stack of hairlines spreading apart downwards, as layers come off a stack. */
    stave: "linear-gradient(to bottom, color-mix(in srgb, var(--destack-color-foreground) 24%, transparent) 0 1px, transparent 0 3px, color-mix(in srgb, var(--destack-color-foreground) 24%, transparent) 0 4px, transparent 0 8px, color-mix(in srgb, var(--destack-color-foreground) 24%, transparent) 0 9px, transparent 0 15px, color-mix(in srgb, var(--destack-color-foreground) 24%, transparent) 0 16px, transparent 0 24px, color-mix(in srgb, var(--destack-color-foreground) 24%, transparent) 0 25px, transparent 0)",
    /** The height of a stave, its last hairline at the bottom. */
    staveHeight: "25px",
});

/** The twelve-column frame and the rules drawn between its cells. */
export const lattice = style.create({
    /** A full-width band on the shared columns, closed by the frame edges. */
    frame: {
        borderImageSlice: 1,
        borderImageSource: CHAIN,
        borderInlineStyle: "solid",
        borderInlineWidth: { default: stroke.border, [media.maxMd]: 0 },
        display: "grid",
        gridTemplateColumns: `repeat(${frame.columns}, minmax(0, 1fr))`,
        marginInline: "auto",
        maxWidth: measure.width,
        minWidth: 0,
        position: "relative",
        width: "100%",
    },

    /** A homepage section one screen tall on desktop, so every section shares one height. */
    section: {
        height: { default: measure.section, [media.maxLg]: "auto" },
    },

    /** A band whose cells sit a band apart. */
    ruled: {
        backgroundClip: "padding-box",
        backgroundImage: rule.band,
        gap: rule.bandHeight,
    },

    /** A ruled band's cell in the page colour, its band's hairlines run across the window. */
    cell: {
        backgroundColor: surface.cell,
        borderImageOutset: `${rule.bandHeight} 100vw 0`,
        borderImageSlice: "8 0 0 0",
        // edge the band with hairlines that run on across the margins, its strip staying in the frame
        borderImageSource: { default: BAND_EDGES, ":first-child": "none" },
        borderImageWidth: `${rule.bandHeight} 0 0 0`,
        minWidth: 0,
    },

    /** A figure cell of a ruled band, unrendered off screen. */
    figureCell: {
        containIntrinsicSize: "auto 32rem",
        contentVisibility: { default: "auto", ":is([data-near] *)": "visible" },
        display: "grid",
        gap: "0.75rem",
        gridTemplateRows: "auto minmax(0, 1fr) auto",
        minHeight: 0,
        padding: `1.5rem ${measure.inset}`,
    },

    /** The space between two sections: a closing rule, open sky, then the next head. */
    interval: {
        backgroundImage: {
            default: [
                // mark the rails where the closing rule and both band rules cross them
                CORE_START,
                CORE_END,
                CORE_START,
                CORE_END,
                CORE_START,
                CORE_END,
                MARK_ARMS,
                MARK_ARMS,
                MARK_ARMS,
                MARK_STEMS,
                MARK_STEMS,
                MARK_STEMS,
                // rule the close and both band edges
                `linear-gradient(${RULE}, ${RULE})`,
                `linear-gradient(${RULE}, ${RULE})`,
                `linear-gradient(${RULE}, ${RULE})`,
                // tick the band's top rule at each column, as a chart marks its coordinates
                TICKS,
            ].join(", "),
            [media.maxMd]: [
                `linear-gradient(${RULE}, ${RULE})`,
                `linear-gradient(${RULE}, ${RULE})`,
                `linear-gradient(${RULE}, ${RULE})`,
            ].join(", "),
        },
        backgroundPosition: {
            default: [
                "center top",
                "center top",
                `center top ${GAP}`,
                `center top ${GAP}`,
                "center bottom",
                "center bottom",
                `center top ${EDGE}`,
                `center top calc(${EDGE} + ${GAP})`,
                `center bottom ${EDGE}`,
                "center top",
                `center top ${GAP}`,
                "center bottom",
                `center top ${EDGE}`,
                `center top calc(${EDGE} + ${GAP})`,
                `center bottom ${EDGE}`,
                `center top calc(${EDGE} + ${GAP} + ${stroke.border})`,
            ].join(", "),
            [media.maxMd]: [
                `center top ${EDGE}`,
                `center top calc(${EDGE} + ${GAP})`,
                `center bottom ${EDGE}`,
            ].join(", "),
        },
        backgroundRepeat: "no-repeat",
        backgroundSize: {
            default: [
                `${ARMS_WIDTH} ${MARK}`,
                `${ARMS_WIDTH} ${MARK}`,
                `${ARMS_WIDTH} ${MARK}`,
                `${ARMS_WIDTH} ${MARK}`,
                `${ARMS_WIDTH} ${MARK}`,
                `${ARMS_WIDTH} ${MARK}`,
                `${ARMS_WIDTH} ${stroke.border}`,
                `${ARMS_WIDTH} ${stroke.border}`,
                `${ARMS_WIDTH} ${stroke.border}`,
                `${measure.width} ${MARK}`,
                `${measure.width} ${MARK}`,
                `${measure.width} ${MARK}`,
                `100% ${stroke.border}`,
                `100% ${stroke.border}`,
                `100% ${stroke.border}`,
                `${measure.width} 8px`,
            ].join(", "),
            [media.maxMd]: [
                `100% ${stroke.border}`,
                `100% ${stroke.border}`,
                `100% ${stroke.border}`,
            ].join(", "),
        },
        height: `calc(${GAP} + ${BAND} + 2 * ${EDGE})`,
        marginBlock: `calc(-1 * ${EDGE})`,
        position: "relative",
        // lay the rail marks over the sections the interval overlaps
        zIndex: 2,
        // run the rails through the gap as centre lines
        "::after": {
            borderBlockWidth: 0,
            borderImageSlice: 1,
            borderImageSource: CHAIN,
            borderInlineStyle: "solid",
            borderInlineWidth: stroke.border,
            boxSizing: "border-box",
            content: '""',
            display: { default: "block", [media.maxMd]: "none" },
            insetBlock: 0,
            left: "50%",
            pointerEvents: "none",
            position: "absolute",
            transform: "translateX(-50%)",
            width: measure.width,
        },
    },

    /** The section cut of an interval: a star and its name at each rail. */
    cut: {
        alignItems: "center",
        bottom: `calc(${EDGE} + ${BAND})`,
        color: MARK_INK,
        columnGap: "0.5rem",
        display: { default: "none", "@media (min-width: 1360px)": "flex" },
        fontFamily: font.code,
        fontSize: "0.75rem",
        fontWeight: 600,
        letterSpacing: "0.1em",
        pointerEvents: "none",
        position: "absolute",
        // centre the cut on the band's top rule
        transform: "translateY(50%)",
    },

    /** The cut left of the left rail, its stroke reaching for the rail. */
    cutStart: {
        right: `calc(50% + ${measure.width} / 2 + 8px)`,
    },

    /** The cut right of the right rail, drawn as the left one's mirror. */
    cutEnd: {
        flexDirection: "row-reverse",
        left: `calc(50% + ${measure.width} / 2 + 8px)`,
    },

    /** The end of a cut line: a small four-point star in the signal orange. */
    cutStroke: {
        backgroundColor: "currentColor",
        clipPath: "polygon(50% 0, 60% 40%, 100% 50%, 60% 60%, 50% 100%, 40% 60%, 0 50%, 40% 40%)",
        height: "11px",
        width: "11px",
    },

    /** A stave along the top of a band, its hairlines spreading apart into the band. */
    stave: {
        backgroundImage: rule.stave,
        backgroundRepeat: "no-repeat",
        backgroundSize: `100% ${rule.staveHeight}`,
        height: rule.staveHeight,
        insetInline: 0,
        pointerEvents: "none",
        position: "absolute",
        top: 0,
    },

    /** The zone strip along a sheet's edge: its twelve columns ticked as a chart's coordinates. */
    zones: {
        backgroundImage: {
            default: `${TICKS}, ${rule.band}`,
            [media.maxMd]: "none",
        },
        backgroundPosition: `left bottom ${rule.bandHeight}, left bottom`,
        backgroundRepeat: "no-repeat",
        backgroundSize: `100% 8px, 100% ${rule.bandHeight}`,
        display: { default: "grid", [media.maxMd]: "none" },
        gridTemplateColumns: `repeat(${frame.columns}, minmax(0, 1fr))`,
        height: "1.75rem",
    },

    /** A zone strip under a sheet's bottom edge, its ruler hung from the top. */
    zonesBottom: {
        backgroundPosition: `left top ${rule.bandHeight}, left top`,
    },

    /** The running head of an interval, set on the frame's width over the dots. */
    head: {
        alignItems: "center",
        bottom: EDGE,
        display: "flex",
        height: BAND,
        insetInline: 0,
        justifyContent: "space-between",
        marginInline: "auto",
        maxWidth: measure.width,
        paddingInline: measure.inset,
        position: "absolute",
    },

    /** A guide word of a running head, in small capitals over the dots. */
    guide: {
        color: color.mutedForeground,
        fontFamily: font.code,
        fontSize: "0.6875rem",
        letterSpacing: "0.1em",
        lineHeight: "1.5rem",
        paddingInline: "0.625rem",
        textTransform: "uppercase",
        whiteSpace: "nowrap",
    },

    /** The headword guide of a running head, dropped on phones where the entry repeats it. */
    guideWord: {
        display: { default: "inline", [screen.phone]: "none", [screen.smallPhone]: "none" },
    },

    /** The section number of a running head, in the signal orange. */
    number: {
        color: swatch.accentSolid,
        fontWeight: 600,
    },

    /** A row of crossing marks where a full-width edge meets both rails, laid over the edge. */
    crossings: {
        backgroundImage: `${CORE_START}, ${CORE_END}, ${MARK_ARMS}, ${MARK_STEMS}`,
        backgroundPosition: "center",
        backgroundRepeat: "no-repeat",
        backgroundSize: `${ARMS_WIDTH} ${MARK}, ${ARMS_WIDTH} ${MARK}, ${ARMS_WIDTH} ${stroke.border}, ${measure.width} ${MARK}`,
        display: { default: "block", [media.maxMd]: "none" },
        height: MARK,
        insetInline: 0,
        pointerEvents: "none",
        position: "absolute",
        zIndex: 2,
    },

    /** Crossing marks on a band's bottom edge. */
    crossingsBottom: {
        bottom: `calc(-1 * ${EDGE})`,
    },

    /** Crossing marks on a band's top edge. */
    crossingsTop: {
        top: `calc(-1 * ${EDGE})`,
    },

    /** A rule along the right edge of a cell. */
    ruleRight: {
        borderRightColor: RULE,
        borderRightStyle: "solid",
        borderRightWidth: stroke.border,
    },

    /** A rule along the bottom edge of a cell or band, run across the window. */
    ruleBottom: {
        borderBottomColor: RULE,
        borderBottomStyle: "solid",
        borderBottomWidth: stroke.border,
        position: "relative",
        "::after": {
            backgroundColor: RULE,
            bottom: `calc(-1 * ${stroke.border})`,
            content: '""',
            height: stroke.border,
            left: "50%",
            pointerEvents: "none",
            position: "absolute",
            transform: "translateX(-50%)",
            width: "200vw",
        },
    },
});
