import * as style from "@destack/style";
import { fade } from "./motion.stylex.ts";
import { motion } from "../token/tokens.stylex.ts";

/** The scale an overlay grows from as it enters and shrinks to as it leaves, never from nothing. */
const HIDDEN_SCALE = "scale(0.96)";

/** The scale an item of a row grows from, half its size, or its own with reduced motion. */
const ITEM_SCALE = "scale(calc(1 - 0.5 * var(--destack-motion-scale, 1)))";

/** How far a panel slides in from its edge as it opens, a hint of where it came from. */
const PANEL_OFFSET = "0.5rem";

/** The properties an overlay moves through, in the order of each preset's durations. */
const PROPERTIES = "opacity, transform, display, overlay";

/** The properties a folding part moves through: its two fades, then its movement. */
const FOLD_PROPERTIES =
    "opacity, visibility, margin-inline-start, margin-inline-end, clip-path, translate";

/** The fade of what opens all day, such as a menu or a dialog. */
const SHORT_FADE = fade.short;

/** The same fade leaving: two thirds of its entrance, as a dismissal is quick. */
const SHORT_FADE_EXIT = `calc(${SHORT_FADE} * 2 / 3)`;

/** The fade of what moves a part of the page, such as a sheet, at least the reduced fade. */
const MEDIUM_FADE = `max(${motion.durationMedium}, ${fade.reduced})`;

/** The same fade leaving. */
const MEDIUM_FADE_EXIT = `calc(${MEDIUM_FADE} * 2 / 3)`;

/** The movement of a part of the page leaving. */
const MEDIUM_MOVE_EXIT = `calc(${motion.durationMedium} * 2 / 3)`;

/** The durations of a popover or a dialog entering, for each of the properties. */
const SHORT = `${SHORT_FADE}, ${motion.durationShort}, ${SHORT_FADE}, ${SHORT_FADE}`;

/** The durations of a popover or a dialog leaving. */
const SHORT_EXIT = `${SHORT_FADE_EXIT}, calc(${motion.durationShort} * 2 / 3), ${SHORT_FADE_EXIT}, ${SHORT_FADE_EXIT}`;

/** The durations of a sheet entering. */
const MEDIUM = `${MEDIUM_FADE}, ${motion.durationMedium}, ${MEDIUM_FADE}, ${MEDIUM_FADE}`;

/** The durations of a sheet leaving. */
const MEDIUM_EXIT = `${MEDIUM_FADE_EXIT}, ${MEDIUM_MOVE_EXIT}, ${MEDIUM_FADE_EXIT}, ${MEDIUM_FADE_EXIT}`;

/** A drawer's movement, as long and on the curve of Vaul's, which follow iOS sheets. */
const DRAWER_EASING = "cubic-bezier(0.32, 0.72, 0, 1)";

/** A drawer's fade: its slide, and at least the reduced fade. */
const DRAWER_FADE = `max(${motion.durationLong}, ${fade.reduced})`;

/** An overlay the keyboard opened or closed, which people do too often to wait for. */
const INSTANT = ":is([data-instant])";

/** A popover that is open, as a popover or as a modal. */
const SHOWN = ":is(:popover-open, :modal)";

/** A dialog that is open, over the page or beside it. */
const OPEN = ":is([open])";

/** The fade and scale of overlays entering and leaving the top layer, after Emil Kowalski. */
export const transition = style.create({
    /** A popover over the page, growing from the side it is anchored to. */
    popover: {
        opacity: { default: 0, ":popover-open": { default: 1, "@starting-style": 0 } },
        transform: {
            default: HIDDEN_SCALE,
            ":popover-open": { default: "none", "@starting-style": HIDDEN_SCALE },
        },
        transitionProperty: PROPERTIES,
        transitionDuration: {
            default: SHORT_EXIT,
            [INSTANT]: "0s",
            ":popover-open": { default: SHORT, [INSTANT]: "0s" },
        },
        transitionTimingFunction: motion.easingEmphasised,
        transitionBehavior: "allow-discrete",
    },
    /** A popover shown as a modal, growing from the side it is anchored to. */
    modalPopover: {
        opacity: { default: 0, ":modal": { default: 1, "@starting-style": 0 } },
        transform: {
            default: HIDDEN_SCALE,
            ":modal": { default: "none", "@starting-style": HIDDEN_SCALE },
        },
        transitionProperty: PROPERTIES,
        transitionDuration: {
            default: SHORT_EXIT,
            [INSTANT]: "0s",
            ":modal": { default: SHORT, [INSTANT]: "0s" },
        },
        transitionTimingFunction: motion.easingEmphasised,
        transitionBehavior: "allow-discrete",
    },
    /** A dialog, growing from the middle of the screen. */
    dialog: {
        opacity: { default: 0, [OPEN]: { default: 1, "@starting-style": 0 } },
        transform: {
            default: HIDDEN_SCALE,
            [OPEN]: { default: "none", "@starting-style": HIDDEN_SCALE },
        },
        transitionProperty: PROPERTIES,
        transitionDuration: {
            default: SHORT_EXIT,
            [INSTANT]: "0s",
            [OPEN]: { default: SHORT, [INSTANT]: "0s" },
        },
        transitionTimingFunction: motion.easingEmphasised,
        transitionBehavior: "allow-discrete",
    },
    /** A sheet, fading as it slides in from the edge its side sets. */
    sheet: {
        opacity: { default: 0, [OPEN]: { default: 1, "@starting-style": 0 } },
        transitionProperty: PROPERTIES,
        transitionDuration: {
            default: MEDIUM_EXIT,
            [INSTANT]: "0s",
            [OPEN]: { default: MEDIUM, [INSTANT]: "0s" },
        },
        transitionTimingFunction: motion.easingEmphasised,
        transitionBehavior: "allow-discrete",
    },
    /** A popover at the bottom edge of a compact window, fading as it slides up from it. */
    popoverSheet: {
        opacity: { default: 0, [SHOWN]: { default: 1, "@starting-style": 0 } },
        transform: {
            default: "translateY(100%)",
            [SHOWN]: { default: "none", "@starting-style": "translateY(100%)" },
        },
        transitionProperty: `${PROPERTIES}, translate`,
        transitionDuration: {
            default: MEDIUM_EXIT,
            [INSTANT]: "0s",
            [SHOWN]: { default: MEDIUM, [INSTANT]: "0s" },
        },
        transitionTimingFunction: motion.easingEmphasised,
        transitionBehavior: "allow-discrete",
    },
    /** A drawer, sliding with the swipe it was let go from, after Vaul. */
    drawer: {
        transitionProperty: "opacity, transform, translate, display, overlay",
        transitionDuration: `${DRAWER_FADE}, ${motion.durationLong}, ${motion.durationLong}, ${DRAWER_FADE}, ${DRAWER_FADE}`,
        transitionTimingFunction: DRAWER_EASING,
    },
    /** A panel opening at the end, such as a peek, fading as it slides in from its edge. */
    panelEnd: {
        opacity: { default: 1, "@starting-style": 0 },
        translate: {
            default: "0",
            "@starting-style": { default: `${PANEL_OFFSET} 0`, ":dir(rtl)": `-${PANEL_OFFSET} 0` },
        },
        transitionProperty: "opacity, translate",
        transitionDuration: `${MEDIUM_FADE}, ${motion.durationMedium}`,
        transitionTimingFunction: motion.easingEmphasised,
    },
    /** A sheet against a side of the page, which a finger moves and lets go. */
    slide: {
        transitionProperty: "translate, opacity, visibility",
        transitionDuration: `${motion.durationMedium}, ${MEDIUM_FADE}, ${MEDIUM_FADE}`,
        transitionTimingFunction: DRAWER_EASING,
    },
    /** A page over another on a phone, sliding in from the end edge. */
    push: {
        translate: {
            default: "0",
            "@starting-style": { default: "100% 0", ":dir(rtl)": "-100% 0" },
        },
    },
    /** The same page sliding off past the end edge. */
    pushed: {
        translate: { default: "100% 0", ":dir(rtl)": "-100% 0" },
    },
    /** A part of the page that makes room as it folds away and back, such as a sidebar. */
    fold: {
        transitionProperty: FOLD_PROPERTIES,
        transitionDuration: `${MEDIUM_FADE}, ${MEDIUM_FADE}, ${motion.durationMedium}, ${motion.durationMedium}, ${motion.durationMedium}, ${motion.durationMedium}`,
        transitionTimingFunction: motion.easingEmphasised,
    },
    /** The same part folding away, faster than it comes back. */
    folded: {
        visibility: "hidden",
        transitionDuration: `${MEDIUM_FADE_EXIT}, ${MEDIUM_FADE_EXIT}, ${MEDIUM_MOVE_EXIT}, ${MEDIUM_MOVE_EXIT}, ${MEDIUM_MOVE_EXIT}, ${MEDIUM_MOVE_EXIT}`,
    },
    /** A surface taking or losing the hover layer, such as a row, a tab or a button. */
    hover: {
        transitionProperty: "background-color, color, border-color, opacity",
        transitionDuration: motion.durationShort,
        transitionTimingFunction: motion.easingStandard,
    },
    /** A control showing as its row or header is pointed at, such as a row's actions. */
    reveal: {
        transitionProperty: "opacity",
        transitionDuration: motion.durationShort,
        transitionTimingFunction: motion.easingStandard,
    },
    /** A part fading in as it appears, such as the tab row of a second tab. */
    appear: {
        opacity: { default: 1, "@starting-style": 0 },
        transitionProperty: "opacity",
        transitionDuration: motion.durationShort,
        transitionTimingFunction: motion.easingStandard,
    },
    /** Content that arrives late, fading in at its place. */
    arrival: {
        opacity: { default: 1, "@starting-style": 0 },
        transitionProperty: "opacity",
        transitionDuration: MEDIUM_FADE,
        transitionTimingFunction: motion.easingStandard,
    },
    /** A dialog a person opens all day, such as the command menu: a short fade in, none out. */
    fade: {
        transform: "none",
        transitionProperty: "opacity",
        transitionDuration: { default: "0s", [OPEN]: SHORT_FADE },
        transitionTimingFunction: motion.easingStandard,
        "::backdrop": {
            transitionDuration: { default: "0s", [OPEN]: SHORT_FADE },
        },
    },
    /** An item that joins its row, growing as the others make room for it. */
    item: {
        opacity: { default: 1, "@starting-style": 0 },
        transform: { default: "none", "@starting-style": ITEM_SCALE },
        transitionProperty: "opacity, transform, margin-inline-start",
        transitionDuration: `${MEDIUM_FADE}, ${motion.durationMedium}, ${motion.durationMedium}`,
        transitionTimingFunction: motion.easingStandard,
    },
    /** An item leaving its row, shrinking faster than it grew. */
    itemLeaving: {
        opacity: 0,
        transform: ITEM_SCALE,
        transitionProperty: "opacity, transform, margin-inline-start",
        transitionDuration: `${MEDIUM_FADE_EXIT}, ${MEDIUM_MOVE_EXIT}, ${MEDIUM_MOVE_EXIT}`,
        transitionTimingFunction: motion.easingStandard,
    },
    /** A notice such as a toast, fading in as it springs to its place. */
    notice: {
        opacity: { default: 1, "@starting-style": 0 },
        transitionProperty: "opacity, transform, translate, height",
        transitionDuration: `${SHORT_FADE}, ${motion.durationLong}, ${motion.durationLong}, ${motion.durationMedium}`,
        transitionTimingFunction: `${motion.easingEmphasised}, ${motion.easingSpring}, ${motion.easingSpring}, ${motion.easingEmphasised}`,
    },
    /** A notice leaving, faster than it came. */
    noticeLeaving: {
        opacity: 0,
        transitionDuration: `${MEDIUM_FADE_EXIT}, ${MEDIUM_MOVE_EXIT}, ${MEDIUM_MOVE_EXIT}, ${MEDIUM_MOVE_EXIT}`,
    },
});
