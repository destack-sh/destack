import { defineConsts } from "@destack/style";

/** The columns of a property sheet, as an inspector shows. */
export const sheet = defineConsts({
    /** The labels in two sevenths of the width, at least 80 pixels, and the values in the rest. */
    columns: "minmax(calc(var(--destack-size-4) + var(--destack-size-1)), 2fr) minmax(0, 5fr)",
});
