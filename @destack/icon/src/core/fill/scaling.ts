import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled scaling core icon. */
const icon = {
    body: '<path vector-effect="non-scaling-stroke" d="M8 12L11 12A1 1 0 0 1 12 13L12 16A1 1 0 0 1 11 17L8 17A1 1 0 0 1 7 16L7 13A1 1 0 0 1 8 12Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M11 3.5L5 3.5A1.5 1.5 0 0 0 3.5 5L3.5 19A1.5 1.5 0 0 0 5 20.5L19 20.5A1.5 1.5 0 0 0 20.5 19L20.5 13M13 11L20.5 3.5M16.5 3.5L20.5 3.5L20.5 7.5"/>',
} satisfies IconDrawing;

export default icon;
