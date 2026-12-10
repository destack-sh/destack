import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the spline-pointer core icon. */
const icon = {
    body: '<path vector-effect="non-scaling-stroke" d="M7 19A2 2 0 0 1 3 19A2 2 0 0 1 7 19ZM21 5A2 2 0 0 1 17 5A2 2 0 0 1 21 5ZM5 17C5 10 10 5 17 5"/><g transform="translate(17.75 17.75) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M4.5 3.5L18.5 9.5L12.5 11.5L10 18L4.5 3.5Z"/><path vector-effect="non-scaling-stroke" d="M12.75 12.75L19.25 19.25"/></g>',
} satisfies IconDrawing;

export default icon;
