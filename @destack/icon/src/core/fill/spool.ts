import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled spool core icon. */
const icon = {
    body: '<path vector-effect="non-scaling-stroke" d="M6 3.5L18 3.5L18 5.5L6 5.5L6 3.5Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M6 18.5L18 18.5L18 20.5L6 20.5L6 18.5Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M8 5.5L8 18.5M16 5.5L16 18.5"/><path vector-effect="non-scaling-stroke" d="M8 9L16 7.5M8 12L16 10.5M8 15L16 13.5"/><path vector-effect="non-scaling-stroke" d="M16 13.5C18 13.5 19.25 14.5 20.5 14"/>',
} satisfies IconDrawing;

export default icon;
