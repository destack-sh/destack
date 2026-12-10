import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the battery-plus core icon. */
const icon = {
    body: '<path vector-effect="non-scaling-stroke" d="M4 7L18 7A1.5 1.5 0 0 1 19.5 8.5L19.5 15.5A1.5 1.5 0 0 1 18 17L4 17A1.5 1.5 0 0 1 2.5 15.5L2.5 8.5A1.5 1.5 0 0 1 4 7Z"/><path vector-effect="non-scaling-stroke" d="M22 10.5L22 13.5"/><g transform="translate(11 12) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M12 5L12 19M5 12L19 12"/></g>',
} satisfies IconDrawing;

export default icon;
