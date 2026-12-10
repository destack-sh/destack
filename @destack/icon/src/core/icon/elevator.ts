import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the elevator core icon. */
const icon = {
    body: '<path vector-effect="non-scaling-stroke" d="M5 3.5H19A1.5 1.5 0 0 1 20.5 5V20.5H3.5V5A1.5 1.5 0 0 1 5 3.5Z"/><path vector-effect="non-scaling-stroke" d="M7 20.5V10h10v10.5M12 10v10.5"/><path vector-effect="non-scaling-stroke" d="M8 7.5l1.5-1.75L11 7.5ZM13 5.75l1.5 1.75L16 5.75Z" fill="currentColor" stroke="none"/>',
} satisfies IconDrawing;

export default icon;
