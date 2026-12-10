import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled tunnel core icon. */
const icon = {
    body: '<mask id="cut-tunnel" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M7 20.5L7 15.5A5 5 0 0 1 17 15.5L17 20.5" stroke="#000"/></mask><g mask="url(#cut-tunnel)"><path vector-effect="non-scaling-stroke" d="M2.5 20.5C2.5 11.5 6.75 4.5 12 4.5C17.25 4.5 21.5 11.5 21.5 20.5L2.5 20.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
