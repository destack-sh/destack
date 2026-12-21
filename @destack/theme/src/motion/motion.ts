import * as style from "@destack/style";
import { fade } from "./motion.stylex.ts";
import { motion } from "../token/tokens.stylex.ts";

/** The scale an overlay grows from as it enters and shrinks to as it leaves, never from nothing. */
const HIDDEN_SCALE = "scale(0.96)";

/** How far a panel slides in from its edge as it opens, a hint of where it came from. */
const PANEL_OFFSET = "0.5rem";

/** The properties an overlay moves through, in the order of each preset's durations. */
const PROPERTIES = "opacity, transform, display, overlay";

/** A popover's fade: its entrance, and at least the reduced fade. */
const SHORT_FADE = `max(${motion.durationShort}, ${fade.reduced})`;

/** A popover's fade leaving: two thirds of its entrance, as a dismissal is quick. */
const SHORT_FADE_EXIT = `calc(${SHORT_FADE} * 2 / 3)`;

/** A dialog's movement: two thirds of a sheet's, which travels farther, as shadcn/ui's. */
const DIALOG_MOVE = `calc(${motion.durationMedium} * 2 / 3)`;

/** The durations of a dialog entering. */
const DIALOG = `${fade.dialog}, ${DIALOG_MOVE}, ${fade.dialog}, ${fade.dialog}`;

/** The durations of a dialog leaving, two thirds of its entrance. */
const DIALOG_EXIT = `calc(${fade.dialog} * 2 / 3), calc(${DIALOG_MOVE} * 2 / 3), calc(${fade.dialog} * 2 / 3), calc(${fade.dialog} * 2 / 3)`;

/** A sheet's fade: its entrance, and at least the reduced fade. */
const MEDIUM_FADE = `max(${motion.durationMedium}, ${fade.reduced})`;

/** A sheet's fade leaving: two thirds of its entrance. */
const MEDIUM_FADE_EXIT = `calc(${MEDIUM_FADE} * 2 / 3)`;

/** The durations of a popover entering, for each of the properties. */
const SHORT = `${SHORT_FADE}, ${motion.durationShort}, ${SHORT_FADE}, ${SHORT_FADE}`;

/** The durations of a popover leaving. */
const SHORT_EXIT = `${SHORT_FADE_EXIT}, calc(${motion.durationShort} * 2 / 3), ${SHORT_FADE_EXIT}, ${SHORT_FADE_EXIT}`;

/** The durations of a sheet entering, which moves for longer than a popover. */
const MEDIUM = `${MEDIUM_FADE}, ${motion.durationMedium}, ${MEDIUM_FADE}, ${MEDIUM_FADE}`;

/** The durations of a sheet leaving. */
const MEDIUM_EXIT = `${MEDIUM_FADE_EXIT}, calc(${motion.durationMedium} * 2 / 3), ${MEDIUM_FADE_EXIT}, ${MEDIUM_FADE_EXIT}`;

/** A notice's movement: Sonner's slower slide, four thirds of a sheet's. */
const NOTICE_MOVE = `calc(${motion.durationMedium} * 4 / 3)`;

/** A notice's fade: its slide, and at least the reduced fade. */
const NOTICE_FADE = `max(${NOTICE_MOVE}, ${fade.reduced})`;

/** A notice's movement leaving: two thirds of a sheet's entrance, as Sonner's exit. */
const NOTICE_MOVE_EXIT = `calc(${motion.durationMedium} * 2 / 3)`;

/** A notice's fade leaving: its slide out, and at least two thirds of the reduced fade. */
const NOTICE_FADE_EXIT = `max(${NOTICE_MOVE_EXIT}, calc(${fade.reduced} * 2 / 3))`;

/** A drawer's movement, as long and on the curve of Vaul's, which follow iOS sheets. */
const DRAWER_EASING = "cubic-bezier(0.32, 0.72, 0, 1)";

/** A drawer's fade: its slide, and at least the reduced fade. */
const DRAWER_FADE = `max(${motion.durationLong}, ${fade.reduced})`;

/** An overlay the keyboard opened or closed, which people do too often to wait for. */
const INSTANT = ":is([data-instant])";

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
            default: DIALOG_EXIT,
            [INSTANT]: "0s",
            [OPEN]: { default: DIALOG, [INSTANT]: "0s" },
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
    /** A drawer, sliding with the swipe it was let go from, after Vaul. */
    drawer: {
        transitionProperty: "opacity, transform, translate, display, overlay",
        transitionDuration: `${DRAWER_FADE}, ${motion.durationLong}, ${motion.durationLong}, ${DRAWER_FADE}, ${DRAWER_FADE}`,
        transitionTimingFunction: DRAWER_EASING,
    },
    /** A panel opening at the start, such as a sidebar, fading as it slides in from its edge. */
    panelStart: {
        opacity: { default: 1, "@starting-style": 0 },
        translate: {
            default: "0",
            "@starting-style": { default: `-${PANEL_OFFSET} 0`, ":dir(rtl)": `${PANEL_OFFSET} 0` },
        },
        transitionProperty: "opacity, translate",
        transitionDuration: `${MEDIUM_FADE}, ${motion.durationMedium}`,
        transitionTimingFunction: motion.easingEmphasised,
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
    /** A surface taking or losing the hover layer, such as a row, a tab or a button. */
    hover: {
        transitionProperty: "background-color, color, border-color",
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
    /** An overlay that never moves, such as a command palette. */
    instant: {
        transitionDuration: "0s",
        "::backdrop": { transitionDuration: "0s" },
    },
    /** A notice such as a toast, fading as it slides in from the edge it sits at, after Sonner. */
    notice: {
        opacity: { default: 1, "@starting-style": 0 },
        transitionProperty: "opacity, transform, translate, height",
        transitionDuration: `${NOTICE_FADE}, ${NOTICE_MOVE}, ${NOTICE_MOVE}, ${NOTICE_MOVE}`,
        transitionTimingFunction: motion.easingEmphasised,
    },
    /** A notice leaving, faster than it came. */
    noticeLeaving: {
        opacity: 0,
        transitionDuration: `${NOTICE_FADE_EXIT}, ${NOTICE_MOVE_EXIT}, ${NOTICE_MOVE_EXIT}, ${NOTICE_MOVE_EXIT}`,
    },
});
