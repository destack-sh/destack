import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the circle-x core icon. */
const icon = {
    body: '<path vector-effect="non-scaling-stroke" d="M20.5 12a8.5 8.5 0 1 1 -17 0a8.5 8.5 0 1 1 17 0Z"/><g transform="translate(12 12) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M7 7L17 17M17 7L7 17"/></g>',
} satisfies IconDrawing;

export default icon;
