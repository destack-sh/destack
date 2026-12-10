import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled magnet core icon. */
const icon = {
    body: '<mask id="cut-magnet" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M5 7.5L9.5 7.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M14.5 7.5L19 7.5" stroke="#000"/></mask><g mask="url(#cut-magnet)"><path vector-effect="non-scaling-stroke" d="M5 3.5L9.5 3.5L9.5 11.5A2.5 2.5 0 0 0 14.5 11.5L14.5 3.5L19 3.5L19 11.5A7 7 0 0 1 5 11.5L5 3.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
