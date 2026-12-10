import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the circle-code core icon. */
const icon = {
    body: '<path vector-effect="non-scaling-stroke" d="M20.5 12a8.5 8.5 0 1 1 -17 0a8.5 8.5 0 1 1 17 0Z"/><g transform="translate(12 12) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M8.5 6.5L3 12L8.5 17.5M15.5 6.5L21 12L15.5 17.5"/></g>',
} satisfies IconDrawing;

export default icon;
