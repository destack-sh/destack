import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the brick-wall core icon. */
const icon = {
    body: '<path vector-effect="non-scaling-stroke" d="M5 3.5L19 3.5A1.5 1.5 0 0 1 20.5 5L20.5 19A1.5 1.5 0 0 1 19 20.5L5 20.5A1.5 1.5 0 0 1 3.5 19L3.5 5A1.5 1.5 0 0 1 5 3.5Z"/><path vector-effect="non-scaling-stroke" d="M3.5 9.25L20.5 9.25"/><path vector-effect="non-scaling-stroke" d="M3.5 14.75L20.5 14.75"/><path vector-effect="non-scaling-stroke" d="M12 3.5L12 9.25"/><path vector-effect="non-scaling-stroke" d="M8 9.25L8 14.75"/><path vector-effect="non-scaling-stroke" d="M16 9.25L16 14.75"/><path vector-effect="non-scaling-stroke" d="M12 14.75L12 20.5"/>',
} satisfies IconDrawing;

export default icon;
