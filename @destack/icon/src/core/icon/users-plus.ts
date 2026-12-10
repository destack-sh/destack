import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the users-plus core icon. */
const icon = {
    body: '<path vector-effect="non-scaling-stroke" d="M12.25 8.25A3.25 3.25 0 0 1 5.75 8.25A3.25 3.25 0 0 1 12.25 8.25ZM2.5 20C3.1 16.6 5.7 14.75 9 14.75C10.56 14.75 11.97 15.17 13.08 15.96"/><path vector-effect="non-scaling-stroke" d="M15.5 5.2A3.25 3.25 0 0 1 15.5 11.3"/><g transform="translate(17.75 17.75) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M12 5L12 19M5 12L19 12"/></g>',
} satisfies IconDrawing;

export default icon;
