import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled castle core icon. */
const icon = {
    body: '<mask id="cut-castle" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M3.5 11L20.5 11" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M10 20.5L10 16.5A2 2 0 0 1 14 16.5L14 20.5" stroke="#000"/></mask><g mask="url(#cut-castle)"><path vector-effect="non-scaling-stroke" d="M3.5 20.5L3.5 5L6.5 5L6.5 7.5L9.5 7.5L9.5 5L14.5 5L14.5 7.5L17.5 7.5L17.5 5L20.5 5L20.5 20.5L3.5 20.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M2 20.5L22 20.5"/>',
} satisfies IconDrawing;

export default icon;
