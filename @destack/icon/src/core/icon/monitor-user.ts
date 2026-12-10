import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the monitor-user core icon. */
const icon = {
    body: '<path vector-effect="non-scaling-stroke" d="M4 3.5L20 3.5A1.5 1.5 0 0 1 21.5 5L21.5 15A1.5 1.5 0 0 1 20 16.5L4 16.5A1.5 1.5 0 0 1 2.5 15L2.5 5A1.5 1.5 0 0 1 4 3.5Z"/><path vector-effect="non-scaling-stroke" d="M8 21L16 21"/><path vector-effect="non-scaling-stroke" d="M12 16.5L12 21"/><g transform="translate(12 10) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M15.75 8A3.75 3.75 0 1 1 8.25 8A3.75 3.75 0 1 1 15.75 8Z"/><path vector-effect="non-scaling-stroke" d="M5 20.5C5.75 16.75 8.5 14.75 12 14.75C15.5 14.75 18.25 16.75 19 20.5"/></g>',
} satisfies IconDrawing;

export default icon;
