import { defineConsts, defineVars } from "@destack/style";
import { media } from "@destack/style/media.stylex";

/** The bar atop a pane or a region. */
export const bar = defineConsts({
    /** The height of a bar. */
    height: "max(var(--destack-size-2) + var(--destack-space-1), var(--destack-bar-least))",
    /** The room from a pane's edge to the first glyph of its bar, its lists and its pages. */
    inset: "calc(var(--destack-space-2) + var(--destack-space-row-inset))",
    /** The room from a pane's edge to a small icon button whose glyph stands at the inset. */
    end: "calc(var(--destack-space-2) + var(--destack-space-row-inset) - (var(--destack-size-1) - var(--destack-icon-base)) / 2)",
});

/** The room around a document's column: 32px in a pane of 600px, 48px from 800px. */
export const margin = defineConsts({
    /** The room above and below the column. */
    block: "clamp(var(--destack-space-5), 8cqw - 1rem, var(--destack-space-8))",
    /** The least room beside the column, where a finger takes the lines themselves. */
    touch: "clamp(var(--destack-space-2) + var(--destack-space-row-inset), 8cqw - 1rem, var(--destack-space-8))",
    /** The least room beside the column where a pointer hovers, which fits a line's grip. */
    hover: "clamp(var(--destack-space-6), 8cqw - 1rem, var(--destack-space-8))",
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

/** The room of a notch and a home indicator, zero on a screen drawn in a page. */
export const safeArea = defineVars({
    /** The room at the top. */
    top: "env(safe-area-inset-top)",
    /** The room at the right. */
    right: "env(safe-area-inset-right)",
    /** The room at the bottom. */
    bottom: "env(safe-area-inset-bottom)",
    /** The room at the left. */
    left: "env(safe-area-inset-left)",
});

/** The anchors of what stands at the window's bottom, above which toasts stand. */
export const anchor = defineConsts({
    /** The name of the anchor of a shell's bar. */
    bar: "--destack-shell-bar",
    /** The name of the anchor of a toolbar at the content's bottom. */
    toolbar: "--destack-shell-toolbar",
    /** The room from the window's bottom to the top of the higher one. */
    bottom: "max(anchor(--destack-shell-bar top, 0px), anchor(--destack-shell-toolbar top, 0px))",
});

/** The column of a shell's rail. */
export const column = defineConsts({
    /** The width of the rail, at least that of the window's buttons. */
    rail: "max(var(--destack-size-3) + 2 * var(--destack-space-3), env(titlebar-area-x, var(--titlebar-area-x, 0px)))",
});

/** The sizes of the bands along a shell's edges. */
export const bands = defineVars({
    /** The least height of a bar on touch screens, from Apple's guidelines. */
    "--destack-bar-least": { default: "0px", [media.pointerCoarse]: "44px" },
    /** The room the first bar leaves the window's buttons at its start. */
    room: "0px",
    /** The height of the bar above a group's panes, zero without one. */
    bar: "0px",
    /** The gap around and between panes, zero on phones. */
    gap: "0px",
    /** The gap before the first pane, zero beside a rail or a sidebar. */
    lead: "0px",
    /** The width of a pane's border, zero on phones. */
    edge: "0px",
    /** The radius of a pane's corners, zero on phones. */
    corner: "0px",
    /** The width of the rail beside a start region over the content, zero without a rail. */
    rail: "0px",
    /** The width a side region asks for. */
    region: "0px",
    /** The most width a side region takes beside the content. */
    share: "50cqw",
});
