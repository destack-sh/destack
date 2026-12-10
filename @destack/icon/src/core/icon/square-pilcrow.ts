import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the square-pilcrow core icon. */
const icon = {
    body: '<path vector-effect="non-scaling-stroke" d="M5 3.5H19A1.5 1.5 0 0 1 20.5 5V19A1.5 1.5 0 0 1 19 20.5H5A1.5 1.5 0 0 1 3.5 19V5A1.5 1.5 0 0 1 5 3.5Z"/><g transform="translate(12 12) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M13 4.5L13 19.5M17 4.5L17 19.5M19 4.5L9.5 4.5A4 4 0 0 0 9.5 12.5L13 12.5"/></g>',
} satisfies IconDrawing;

export default icon;
