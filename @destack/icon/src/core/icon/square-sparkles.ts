import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the square-sparkles core icon. */
const icon = {
    body: '<path vector-effect="non-scaling-stroke" d="M5 3.5H19A1.5 1.5 0 0 1 20.5 5V19A1.5 1.5 0 0 1 19 20.5H5A1.5 1.5 0 0 1 3.5 19V5A1.5 1.5 0 0 1 5 3.5Z"/><g transform="translate(12 12) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M12 3c.9 5.6 3.4 8.1 9 9-5.6.9-8.1 3.4-9 9-.9-5.6-3.4-8.1-9-9 5.6-.9 8.1-3.4 9-9Z"/></g>',
} satisfies IconDrawing;

export default icon;
