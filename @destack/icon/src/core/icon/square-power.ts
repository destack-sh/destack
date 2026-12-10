import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the square-power core icon. */
const icon = {
    body: '<path vector-effect="non-scaling-stroke" d="M5 3.5H19A1.5 1.5 0 0 1 20.5 5V19A1.5 1.5 0 0 1 19 20.5H5A1.5 1.5 0 0 1 3.5 19V5A1.5 1.5 0 0 1 5 3.5Z"/><g transform="translate(12 12) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M12 3L12 11M7.5 5.75A8.4 8.4 0 1 0 16.5 5.75"/></g>',
} satisfies IconDrawing;

export default icon;
