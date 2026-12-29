import { defineMarker, defineVars } from "@destack/style";

/** The room a table's rows reach out of the content around, where it stands under a heading. */
export const outset = defineVars({
    /** The room at each side, none for a table that fills its page. */
    inline: "0px",
});

/** Marks a row, whose fill its first and last cell draw out of the content. */
export const rowMarker = defineMarker();
