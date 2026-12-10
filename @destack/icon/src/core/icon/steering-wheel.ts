import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the steering-wheel core icon. */
const icon = {
    body: '<path vector-effect="non-scaling-stroke" d="M20.5 12A8.5 8.5 0 1 1 3.5 12A8.5 8.5 0 1 1 20.5 12Z"/><path vector-effect="non-scaling-stroke" d="M14.5 12A2.5 2.5 0 1 1 9.5 12A2.5 2.5 0 1 1 14.5 12Z"/><path vector-effect="non-scaling-stroke" d="M3.5 11L9.5 11.5"/><path vector-effect="non-scaling-stroke" d="M20.5 11L14.5 11.5"/><path vector-effect="non-scaling-stroke" d="M12 14.5L12 20.5"/>',
} satisfies IconDrawing;

export default icon;
