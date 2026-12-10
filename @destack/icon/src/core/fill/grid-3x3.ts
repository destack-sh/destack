import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled grid-3x3 core icon. */
const icon = {
    body: '<mask id="cut-grid-3x3" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M4 9.33L20 9.33" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M4 14.67L20 14.67" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M9.33 4L9.33 20" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M14.67 4L14.67 20" stroke="#000"/></mask><g mask="url(#cut-grid-3x3)"><path vector-effect="non-scaling-stroke" d="M5.5 4L18.5 4A1.5 1.5 0 0 1 20 5.5L20 18.5A1.5 1.5 0 0 1 18.5 20L5.5 20A1.5 1.5 0 0 1 4 18.5L4 5.5A1.5 1.5 0 0 1 5.5 4Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
