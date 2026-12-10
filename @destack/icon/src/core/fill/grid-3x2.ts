import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled grid-3x2 core icon. */
const icon = {
    body: '<mask id="cut-grid-3x2" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M3.5 12L20.5 12" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M9.17 3.5L9.17 20.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M14.83 3.5L14.83 20.5" stroke="#000"/></mask><g mask="url(#cut-grid-3x2)"><path vector-effect="non-scaling-stroke" d="M5 3.5L19 3.5A1.5 1.5 0 0 1 20.5 5L20.5 19A1.5 1.5 0 0 1 19 20.5L5 20.5A1.5 1.5 0 0 1 3.5 19L3.5 5A1.5 1.5 0 0 1 5 3.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
