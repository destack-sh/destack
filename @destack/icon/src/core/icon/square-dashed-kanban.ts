import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the square-dashed-kanban core icon. */
const icon = {
    body: '<path vector-effect="non-scaling-stroke" d="M3.5 6V5A1.5 1.5 0 0 1 5 3.5h1M18 3.5h1A1.5 1.5 0 0 1 20.5 5v1M20.5 18v1a1.5 1.5 0 0 1-1.5 1.5h-1M6 20.5H5A1.5 1.5 0 0 1 3.5 19v-1M10 3.5h4M20.5 10v4M14 20.5h-4M3.5 14v-4"/><g transform="translate(12 12) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M4.5 3L6.5 3A1.5 1.5 0 0 1 8 4.5L8 13.5A1.5 1.5 0 0 1 6.5 15L4.5 15A1.5 1.5 0 0 1 3 13.5L3 4.5A1.5 1.5 0 0 1 4.5 3Z"/><path vector-effect="non-scaling-stroke" d="M11 3L13 3A1.5 1.5 0 0 1 14.5 4.5L14.5 19.5A1.5 1.5 0 0 1 13 21L11 21A1.5 1.5 0 0 1 9.5 19.5L9.5 4.5A1.5 1.5 0 0 1 11 3Z"/><path vector-effect="non-scaling-stroke" d="M17.5 3L19.5 3A1.5 1.5 0 0 1 21 4.5L21 9.5A1.5 1.5 0 0 1 19.5 11L17.5 11A1.5 1.5 0 0 1 16 9.5L16 4.5A1.5 1.5 0 0 1 17.5 3Z"/></g>',
} satisfies IconDrawing;

export default icon;
