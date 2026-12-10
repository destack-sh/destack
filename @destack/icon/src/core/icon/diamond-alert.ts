import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the diamond-alert core icon. */
const icon = {
    body: '<path vector-effect="non-scaling-stroke" d="M12 2.5 21.5 12 12 21.5 2.5 12Z"/><g transform="translate(12 12) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M12 3.5L12 14.5"/></g><path vector-effect="non-scaling-stroke" d="M13.1 15.57a1.1 1.1 0 1 1 -2.2 0a1.1 1.1 0 1 1 2.2 0Z" fill="currentColor" stroke="none"/>',
} satisfies IconDrawing;

export default icon;
