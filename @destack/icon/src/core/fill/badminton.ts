import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled badminton core icon. */
const icon = {
    body: '<mask id="cut-badminton" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10.75 17.5L10 3.5M13.25 17.5L14 3.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M7.25 7.5L16.75 7.5" stroke="#000"/></mask><g mask="url(#cut-badminton)"><path vector-effect="non-scaling-stroke" d="M9.5 17.5L14.5 17.5L14.5 18.5A2.5 2.5 0 0 1 9.5 18.5L9.5 17.5Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M9.5 17.5L6.5 3.5L17.5 3.5L14.5 17.5" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
