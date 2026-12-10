import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the diamond-arrow-right core icon. */
const icon = {
    body: '<path vector-effect="non-scaling-stroke" d="M12 2.5 21.5 12 12 21.5 2.5 12Z"/><g transform="translate(12 12) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M4 12L19 12M13 6L19 12L13 18"/></g>',
} satisfies IconDrawing;

export default icon;
