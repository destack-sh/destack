import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the moonrise core icon. */
const icon = {
    body: '<path vector-effect="non-scaling-stroke" d="M3 18.5h18"/><path vector-effect="non-scaling-stroke" d="M8 21.5h8"/><g transform="translate(10.5 11) scale(.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M20.5 14.5A8.5 8.5 0 1 1 9.5 3.5a7 7 0 0 0 11 11Z"/></g><path vector-effect="non-scaling-stroke" d="M18 13V5.5M15.5 8 18 5.5 20.5 8"/>',
} satisfies IconDrawing;

export default icon;
