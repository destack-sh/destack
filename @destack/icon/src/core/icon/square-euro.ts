import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the square-euro core icon. */
const icon = {
    body: '<path vector-effect="non-scaling-stroke" d="M5 3.5H19A1.5 1.5 0 0 1 20.5 5V19A1.5 1.5 0 0 1 19 20.5H5A1.5 1.5 0 0 1 3.5 19V5A1.5 1.5 0 0 1 5 3.5Z"/><g transform="translate(12 12) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M19.5 4.81A8.44 8.44 0 1 0 19.5 19.19M2.63 9.81L13.88 9.81M2.63 14.19L13.88 14.19"/></g>',
} satisfies IconDrawing;

export default icon;
