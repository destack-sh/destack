import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled gem core icon. */
const icon = {
    body: '<mask id="cut-gem" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M2.5 8.5L21.5 8.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M9.5 3.5L8 8.5L12 20.5L16 8.5L14.5 3.5" stroke="#000"/></mask><g mask="url(#cut-gem)"><path vector-effect="non-scaling-stroke" d="M6 3.5L18 3.5L21.5 8.5L12 20.5L2.5 8.5L6 3.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
