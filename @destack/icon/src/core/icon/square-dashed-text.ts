import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the square-dashed-text core icon. */
const icon = {
    body: '<path vector-effect="non-scaling-stroke" d="M3.5 6L3.5 5A1.5 1.5 0 0 1 5 3.5L6 3.5M18 3.5L19 3.5A1.5 1.5 0 0 1 20.5 5L20.5 6M20.5 18L20.5 19A1.5 1.5 0 0 1 19 20.5L18 20.5M6 20.5L5 20.5A1.5 1.5 0 0 1 3.5 19L3.5 18M10 3.5L14 3.5M20.5 10L20.5 14M14 20.5L10 20.5M3.5 14L3.5 10"/><g transform="translate(12 12) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M4 6h16M4 12h16M4 18h11"/></g>',
} satisfies IconDrawing;

export default icon;
