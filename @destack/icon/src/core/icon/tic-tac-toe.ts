import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the tic-tac-toe core icon. */
const icon = {
    body: '<path vector-effect="non-scaling-stroke" d="M9 3v18M15 3v18M3 9h18M3 15h18"/><path vector-effect="non-scaling-stroke" d="M7.5 6a1.5 1.5 0 1 1 -3 0a1.5 1.5 0 1 1 3 0Z"/><path vector-effect="non-scaling-stroke" d="M10.5 10.5l3 3M13.5 10.5l-3 3"/><path vector-effect="non-scaling-stroke" d="M19.5 18a1.5 1.5 0 1 1 -3 0a1.5 1.5 0 1 1 3 0Z"/><path vector-effect="non-scaling-stroke" d="M16.5 4.5l3 3M19.5 4.5l-3 3"/>',
} satisfies IconDrawing;

export default icon;
