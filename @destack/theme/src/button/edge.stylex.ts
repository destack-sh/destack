import { defineVars, types } from "@destack/style";

/** How a button meets the edge of a row that aligns with its words. */
export const edge = defineVars({
    /** The margin that moves a button's padding past the edge. */
    outset: types.length<string>("0px"),
});
