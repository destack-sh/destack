import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the hand-heart core icon. */
const icon = {
    body: '<path vector-effect="non-scaling-stroke" d="M3.5 13.5h3l4.5 1.5a1.5 1.5 0 0 1 0 3H8.5M11 18h4.5l4-4a1.5 1.5 0 0 1 2 2.2l-4.5 4.8H8l-4.5-1.5"/><g transform="translate(14 7.5) scale(0.4) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M12 20.5S3.5 15.5 3.5 9.25A4.25 4.25 0 0 1 12 7.5a4.25 4.25 0 0 1 8.5 1.75C20.5 15.5 12 20.5 12 20.5Z"/></g>',
} satisfies IconDrawing;

export default icon;
