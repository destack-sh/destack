import { defineVars } from "@destack/style";

/** The room an overlay keeps around its content, which its sheet's title starts from. */
export const inset = defineVars({
    /** The width of the room, none for content that reaches the edges. */
    size: "0px",
    /** The room above the content, none under a sheet's title. */
    top: "0px",
});
