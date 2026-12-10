import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the square-dashed-mouse-pointer core icon. */
const icon = {
    body: '<path vector-effect="non-scaling-stroke" d="M3.5 6V5A1.5 1.5 0 0 1 5 3.5h1M18 3.5h1A1.5 1.5 0 0 1 20.5 5v1M20.5 18v1a1.5 1.5 0 0 1-1.5 1.5h-1M6 20.5H5A1.5 1.5 0 0 1 3.5 19v-1M10 3.5h4M20.5 10v4M14 20.5h-4M3.5 14v-4"/><g transform="translate(12 12) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M4.5 3.5L18.5 9.5L12.5 11.5L10 18L4.5 3.5Z"/><path vector-effect="non-scaling-stroke" d="M12.75 12.75L19.25 19.25"/></g>',
} satisfies IconDrawing;

export default icon;
