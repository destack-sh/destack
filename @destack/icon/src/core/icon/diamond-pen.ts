import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the diamond-pen core icon. */
const icon = {
    body: '<path vector-effect="non-scaling-stroke" d="M12 2.5 21.5 12 12 21.5 2.5 12Z"/><g transform="translate(12 12) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M17 3.5A2.12 2.12 0 0 1 20 6.5L8.5 18L4 19.5L5.5 15L17 3.5Z"/></g>',
} satisfies IconDrawing;

export default icon;
