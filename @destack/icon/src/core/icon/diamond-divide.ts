import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the diamond-divide core icon. */
const icon = {
    body: '<path vector-effect="non-scaling-stroke" d="M12 2.5 21.5 12 12 21.5 2.5 12Z"/><g transform="translate(12 12) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M5 12L19 12"/><path vector-effect="non-scaling-stroke" d="M13.25 6.5A1.25 1.25 0 1 1 10.75 6.5A1.25 1.25 0 1 1 13.25 6.5ZM13.25 17.5A1.25 1.25 0 1 1 10.75 17.5A1.25 1.25 0 1 1 13.25 17.5Z" fill="currentColor" stroke="none"/></g>',
} satisfies IconDrawing;

export default icon;
