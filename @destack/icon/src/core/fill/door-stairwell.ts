import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled door-stairwell core icon. */
const icon = {
    body: '<mask id="cut-door-stairwell" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M4 18L8 18L8 14L12 14L12 10L16 10L16 6L20 6" stroke="#000"/></mask><g mask="url(#cut-door-stairwell)"><path vector-effect="non-scaling-stroke" d="M5.5 2.5L18.5 2.5A1.5 1.5 0 0 1 20 4L20 20A1.5 1.5 0 0 1 18.5 21.5L5.5 21.5A1.5 1.5 0 0 1 4 20L4 4A1.5 1.5 0 0 1 5.5 2.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
