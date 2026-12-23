import { defineVars } from "@destack/style";

/** The room around a page's column that full-bleed content spans. */
export const bleed = defineVars({
    /** The least room beside the column, a bar's inset where the page is narrow. */
    margin: "0px",
    /** The room from the column to the edges of the page's main content, padding included. */
    gutter: "0px",
    /** The room full-bleed content keeps before and after itself, in line with the column. */
    inset: "0px",
});
