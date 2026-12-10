import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled pants core icon. */
const icon = {
    body: '<mask id="cut-pants" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M6.25 6.5L17.75 6.5" stroke="#000"/></mask><g mask="url(#cut-pants)"><path vector-effect="non-scaling-stroke" d="M6 3.5L18 3.5L19.5 20.5L14.5 20.5L12 10L9.5 20.5L4.5 20.5L6 3.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
