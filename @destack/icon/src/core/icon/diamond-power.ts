import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the diamond-power core icon. */
const icon = {
    body: '<path vector-effect="non-scaling-stroke" d="M12 2.5 21.5 12 12 21.5 2.5 12Z"/><g transform="translate(12 12) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M12 3L12 11M7.5 5.75A8.4 8.4 0 1 0 16.5 5.75"/></g>',
} satisfies IconDrawing;

export default icon;
