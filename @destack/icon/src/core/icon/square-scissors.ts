import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the square-scissors core icon. */
const icon = {
    body: '<path vector-effect="non-scaling-stroke" d="M5 3.5H19A1.5 1.5 0 0 1 20.5 5V19A1.5 1.5 0 0 1 19 20.5H5A1.5 1.5 0 0 1 3.5 19V5A1.5 1.5 0 0 1 5 3.5Z"/><g transform="translate(12 12) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M8.75 6A2.75 2.75 0 1 1 3.25 6A2.75 2.75 0 1 1 8.75 6ZM8.75 18A2.75 2.75 0 1 1 3.25 18A2.75 2.75 0 1 1 8.75 18ZM8.5 7.5L20.5 17M8.5 16.5L20.5 7"/></g>',
} satisfies IconDrawing;

export default icon;
