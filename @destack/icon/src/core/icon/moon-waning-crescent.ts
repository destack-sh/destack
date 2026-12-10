import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the moon-waning-crescent core icon. */
const icon = {
    body: '<g transform="translate(12 12) scale(.91) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M20.5 12a8.5 8.5 0 1 1 -17 0a8.5 8.5 0 1 1 17 0Z"/><g transform="matrix(-1 0 0 1 24 0)"><path vector-effect="non-scaling-stroke" d="M12 3.5a8.5 8.5 0 0 1 0 17a4.5 8.5 0 0 0 0-17Z" fill="currentColor" stroke="none"/></g></g>',
} satisfies IconDrawing;

export default icon;
