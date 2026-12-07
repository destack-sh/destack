import * as style from "@destack/style";
import { frame } from "@destack/style/frame.stylex";
import { screen } from "./screen.stylex";
import { typeScale } from "./type.stylex";

/** The frame's width: the window less its margins, at most the frame's widest. */
const WIDTH = `min(${frame.max}, 100vw - 2 * ${frame.margin})`;

/** The height of the top bar, the footer and toolbar rows. */
const BAR = "56px";

/** The sky between the glass bars and what they sit over. */
const GAP = "0.75rem";

/**
 * The shortest section: its entry, a figure of about 400px and its dock.
 *
 * A 1440 by 900 laptop shows about 770px under the menu bar and a browser with tabs.
 */
const SECTION_FLOOR = "640px";

/** One homepage section on desktop: the window under the top bar, with its dock in view. */
const SECTION = `clamp(${SECTION_FLOOR}, calc(100svh - ${BAR} - 2 * ${GAP}), 1080px)`;

/** The site's measures on the frame: its width and columns, and the homepage's rhythm. */
export const measure = style.defineVars({
    /** The sky between the sheet and the glass bars over and under it. */
    gap: GAP,
    /** The frame width shared by every page. */
    width: WIDTH,
    /** One of the frame's columns, also the square module height. */
    column: `calc(${WIDTH} / ${frame.columns})`,
    /** The height of the top bar, the footer and toolbar rows. */
    bar: BAR,
    /** The height of one homepage section on desktop. */
    section: SECTION,
    /** The headword column's width: the longest headword, de·stack·a·bil·i·ty, at display size. */
    word: `calc(${typeScale.display} * 8.4)`,
    /** The text inset inside a lattice cell. */
    inset: { default: "2rem", [screen.phone]: "20px", [screen.smallPhone]: "20px" },
});
