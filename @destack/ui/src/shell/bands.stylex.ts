import { defineConsts, defineVars } from "@destack/style";

/** The bar atop a pane or a region. */
export const bar = defineConsts({
    /** Its height: a control with a little air. */
    height: "calc(var(--destack-size-2) + var(--destack-space-1))",
});

/** The heights of the bands along a shell's edges. */
export const bands = defineVars({
    /** The height of the tab row, zero without tabs. */
    tabs: "0px",
    /** The width a side region asks for. */
    region: "0px",
});
