import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled tic-tac-toe core icon. */
const icon = {
    body: '<path vector-effect="non-scaling-stroke" d="M7.5 6A1.5 1.5 0 1 1 4.5 6A1.5 1.5 0 1 1 7.5 6Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M19.5 18A1.5 1.5 0 1 1 16.5 18A1.5 1.5 0 1 1 19.5 18Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M9 3L9 21M15 3L15 21M3 9L21 9M3 15L21 15"/><path vector-effect="non-scaling-stroke" d="M10.5 10.5L13.5 13.5M13.5 10.5L10.5 13.5"/><path vector-effect="non-scaling-stroke" d="M16.5 4.5L19.5 7.5M19.5 4.5L16.5 7.5"/>',
} satisfies IconDrawing;

export default icon;
