import { defineConsts } from "@destack/style";

/** The layout properties a part may transition, a list for each kind of part. */
export const transitionProperty = defineConsts({
    /** An indicator alone in its box, such as a selection pill, a fill or a drop preview. */
    indicator: "top, inset-inline-start, width, height, block-size, inline-size, background-color",
    /** A sheet on the top layer, sliding and snapping between sizes. */
    sheet: "transform, height, width, display, overlay",
    /** A toaster moving above a bar or toolbar that appears. */
    toaster: "bottom",
    /** Items of a row moving to another place together, such as marks over a canvas. */
    items: "inset-inline-start, inset-block-start, translate",
    /** A disclosure's panel growing to its content. */
    disclosure: "grid-template-rows, content-visibility",
});

/** The fades of overlays, static as constants must be, over the motion tokens' variables. */
export const fade = defineConsts({
    /** The fade an overlay keeps when reduced motion drops its movement, after Emil Kowalski. */
    reduced: "150ms",
    /** The fade of what opens all day, such as a menu, a dialog and its backdrop. */
    short: "max(var(--destack-motion-duration-short), 150ms)",
});
