import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the whiteboard app icon. */
const icon = {
    body: '<path vector-effect="non-scaling-stroke" d="M4 3.5H20A1.5 1.5 0 0 1 21.5 5V15.5H2.5V5A1.5 1.5 0 0 1 4 3.5ZM6.5 17 5 21.5M17.5 17l1.5 4.5M6 6.5h4v4H6ZM10 8.5h3.5l1.5 2.5h3"/><path vector-effect="non-scaling-stroke" d="M2.5 15.5H21.5V17H2.5Z" fill="currentColor" stroke="none"/>',
} satisfies IconDrawing;

export default icon;
