import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the diamond-x core icon. */
const icon = {
    body: '<path vector-effect="non-scaling-stroke" d="M12 2.5 21.5 12 12 21.5 2.5 12Z"/><g transform="translate(12 12) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M7 7L17 17M17 7L7 17"/></g>',
} satisfies IconDrawing;

export default icon;
