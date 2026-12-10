import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the square-mouse-pointer core icon. */
const icon = {
    body: '<path vector-effect="non-scaling-stroke" d="M5 3.5H19A1.5 1.5 0 0 1 20.5 5V19A1.5 1.5 0 0 1 19 20.5H5A1.5 1.5 0 0 1 3.5 19V5A1.5 1.5 0 0 1 5 3.5Z"/><g transform="translate(12 12) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M4.5 3.5L18.5 9.5L12.5 11.5L10 18L4.5 3.5Z"/><path vector-effect="non-scaling-stroke" d="M12.75 12.75L19.25 19.25"/></g>',
} satisfies IconDrawing;

export default icon;
