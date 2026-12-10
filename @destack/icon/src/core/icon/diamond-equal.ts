import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the diamond-equal core icon. */
const icon = {
    body: '<path vector-effect="non-scaling-stroke" d="M12 2.5 21.5 12 12 21.5 2.5 12Z"/><g transform="translate(12 12) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M5 9L19 9M5 15L19 15"/></g>',
} satisfies IconDrawing;

export default icon;
