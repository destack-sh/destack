import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the circle-arrow-left core icon. */
const icon = {
    body: '<path vector-effect="non-scaling-stroke" d="M20.5 12a8.5 8.5 0 1 1 -17 0a8.5 8.5 0 1 1 17 0Z"/><g transform="translate(12 12) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M20 12L5 12M11 18L5 12L11 6"/></g>',
} satisfies IconDrawing;

export default icon;
