import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled door-closed core icon. */
const icon = {
    body: '<mask id="cut-door-closed" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M15.75 12.5A1 1 0 1 1 13.75 12.5A1 1 0 1 1 15.75 12.5Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-door-closed)"><path vector-effect="non-scaling-stroke" d="M6 20.5L6 5A1.5 1.5 0 0 1 7.5 3.5L16.5 3.5A1.5 1.5 0 0 1 18 5L18 20.5L6 20.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M3 20.5L21 20.5"/>',
} satisfies IconDrawing;

export default icon;
