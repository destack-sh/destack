import { defineMarker, defineVars } from "@destack/style";

/** The marker of an option's icon, whose absence a dialog's option keeps the room of. */
export const iconMarker = defineMarker();

/** The marker of an option, which its parts show more of while it is highlighted. */
export const itemMarker = defineMarker();

/** The options of a command in a dialog. */
export const dialogList = defineVars({
    /** The tallest they grow, and their height in a body, by default what is left. */
    height: "100dvh",
});
