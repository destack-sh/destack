import { defineVars, types } from "@destack/style";

/** The room around a page's column that full-bleed content spans. */
export const bleed = defineVars({
    /** The room above and below the column. */
    block: types.length<string>("20px"),
    /** The least room beside the column. */
    margin: types.length<string>("0px"),
    /** The room from the column to the edges of the page's main content, padding included. */
    gutter: types.length<string>("0px"),
    /** The room full-bleed content keeps before and after itself, in line with the column. */
    inset: types.length<string>("0px"),
});
