import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the book-plus core icon. */
const icon = {
    body: '<path vector-effect="non-scaling-stroke" d="M5 19.5V5.5A2 2 0 0 1 7 3.5H19V21.5H7A2 2 0 0 1 5 19.5Z"/><path vector-effect="non-scaling-stroke" d="M19 17.5H7A2 2 0 0 0 5 19.5"/><g transform="translate(13 10.5) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M12 5L12 19M5 12L19 12"/></g>',
} satisfies IconDrawing;

export default icon;
