import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the map core icon. */
const icon = {
    body: '<path vector-effect="non-scaling-stroke" d="M3 6L9 3.5L15 6L21 3.5L21 18L15 20.5L9 18L3 20.5L3 6Z"/><path vector-effect="non-scaling-stroke" d="M9 3.5L9 18"/><path vector-effect="non-scaling-stroke" d="M15 6L15 20.5"/>',
} satisfies IconDrawing;

export default icon;
