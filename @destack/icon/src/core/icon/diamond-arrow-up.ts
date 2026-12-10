import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the diamond-arrow-up core icon. */
const icon = {
    body: '<path vector-effect="non-scaling-stroke" d="M12 2.5 21.5 12 12 21.5 2.5 12Z"/><g transform="translate(12 12) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M12 20L12 5M6 11L12 5L18 11"/></g>',
} satisfies IconDrawing;

export default icon;
