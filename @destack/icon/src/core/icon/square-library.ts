import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the square-library core icon. */
const icon = {
    body: '<path vector-effect="non-scaling-stroke" d="M5 3.5H19A1.5 1.5 0 0 1 20.5 5V19A1.5 1.5 0 0 1 19 20.5H5A1.5 1.5 0 0 1 3.5 19V5A1.5 1.5 0 0 1 5 3.5Z"/><g transform="translate(12 12) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M4 3.5L4 20.5M8.5 6.5L8.5 20.5M13 3.5L13 20.5"/><path vector-effect="non-scaling-stroke" d="M16.25 6.5L20 20.5"/></g>',
} satisfies IconDrawing;

export default icon;
