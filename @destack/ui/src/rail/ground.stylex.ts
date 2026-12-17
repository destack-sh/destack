import { defineVars } from "@destack/style";

/** The ground behind a rail's tiles, which marks on their corners ring themselves in. */
export const ground = defineVars({
    /** The ground's color: the rail's, or an open group's tint over it. */
    color: "transparent",
});
