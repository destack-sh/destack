import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled slice core icon. */
const icon = {
    body: '<mask id="cut-slice" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10 17.5L8 15.5" stroke="#000"/></mask><g mask="url(#cut-slice)"><path vector-effect="non-scaling-stroke" d="M2.5 20.5L10 20.5L10 17.5L19.75 7.75A1.77 1.77 0 0 0 17.25 5.25L2.5 20.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
