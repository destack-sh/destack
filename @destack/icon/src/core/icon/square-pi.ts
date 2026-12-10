import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the square-pi core icon. */
const icon = {
    body: '<path vector-effect="non-scaling-stroke" d="M5 3.5H19A1.5 1.5 0 0 1 20.5 5V19A1.5 1.5 0 0 1 19 20.5H5A1.5 1.5 0 0 1 3.5 19V5A1.5 1.5 0 0 1 5 3.5Z"/><g transform="translate(12 12) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M4.5 6.5L19.5 6.5M9 6.5L9 19.5M15 6.5L15 17A2.5 2.5 0 0 0 19 19"/></g>',
} satisfies IconDrawing;

export default icon;
