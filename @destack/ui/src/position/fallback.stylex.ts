import { defineVars } from "@destack/style";

/** The places an overlay tries beside its anchor. */
export const fallback = defineVars({
    /** The last one: scrolled on its own side unless the opposite one has more room. */
    last: "--destack-position-fit",
});
