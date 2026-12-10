import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the sticky-note-star core icon. */
const icon = {
    body: '<path vector-effect="non-scaling-stroke" d="M5 3.5L19 3.5A1.5 1.5 0 0 1 20.5 5L20.5 14.5L14.5 20.5L5 20.5A1.5 1.5 0 0 1 3.5 19L3.5 5A1.5 1.5 0 0 1 5 3.5Z"/><path vector-effect="non-scaling-stroke" d="M20.5 14.5L14.5 14.5L14.5 20.5"/><g transform="translate(11 11) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M12 3.5L14.35 9.26L20.56 9.72L15.8 13.74L17.29 19.78L12 16.5L6.71 19.78L8.2 13.74L3.44 9.72L9.65 9.26L12 3.5Z"/></g>',
} satisfies IconDrawing;

export default icon;
