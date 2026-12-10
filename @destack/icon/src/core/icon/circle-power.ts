import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the circle-power core icon. */
const icon = {
    body: '<path vector-effect="non-scaling-stroke" d="M20.5 12a8.5 8.5 0 1 1 -17 0a8.5 8.5 0 1 1 17 0Z"/><g transform="translate(12 12) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M12 3L12 11M7.5 5.75A8.4 8.4 0 1 0 16.5 5.75"/></g>',
} satisfies IconDrawing;

export default icon;
