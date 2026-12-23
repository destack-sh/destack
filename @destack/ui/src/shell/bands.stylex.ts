import { defineConsts, defineVars } from "@destack/style";

/** The bar atop a pane or a region. */
export const bar = defineConsts({
    /** Its height: a control with a little air. */
    height: "calc(var(--destack-size-2) + var(--destack-space-1))",
    /** The room from a pane's edge to the first glyph of its bar, its lists and its pages. */
    inset: "calc(var(--destack-space-2) + var(--destack-space-row-inset))",
    /** The room from a pane's edge to a small icon button whose glyph stands at the inset. */
    end: "calc(var(--destack-space-2) + var(--destack-space-row-inset) - (var(--destack-size-1) - var(--destack-icon-base)) / 2)",
});

/**
 * The room a window's own buttons take from the page's top start corner, none in a browser.
 *
 * It follows the web's Window Controls Overlay, or the properties the desktop sets on its pages.
 */
export const titlebar = defineConsts({
    /** Where the free room of the top row starts. */
    start: "env(titlebar-area-x, var(--titlebar-area-x, 0px))",
    /** The height of the row, zero where no button sits at its start. */
    height: "min(env(titlebar-area-x, var(--titlebar-area-x, 0px)), env(titlebar-area-height, var(--titlebar-area-height, 0px)))",
});

/** The column of a shell's rail. */
export const column = defineConsts({
    /** Its width up to its line, which a sheet beside it reaches under. */
    rail: "calc(var(--destack-size-3) + 2 * var(--destack-space-3))",
});

/** The sizes of the bands along a shell's edges. */
export const bands = defineVars({
    /** The height of the tab row, zero without tabs. */
    tabs: "0px",
    /** The room the first bar leaves the window's buttons at its start. */
    room: "0px",
    /** The width of the rail beside a start region over the content, zero without a rail. */
    rail: "0px",
    /** The width a side region asks for. */
    region: "0px",
    /** The most width a side region takes beside the content. */
    share: "50cqw",
});
