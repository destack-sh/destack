import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled ratio core icon. */
const icon = {
    body: '<mask id="cut-ratio" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M6.5 10.5L6.5 8.5L9.5 8.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M17.5 13.5L17.5 15.5L14.5 15.5" stroke="#000"/></mask><g mask="url(#cut-ratio)"><path vector-effect="non-scaling-stroke" d="M4 5L20 5A1.5 1.5 0 0 1 21.5 6.5L21.5 17.5A1.5 1.5 0 0 1 20 19L4 19A1.5 1.5 0 0 1 2.5 17.5L2.5 6.5A1.5 1.5 0 0 1 4 5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
