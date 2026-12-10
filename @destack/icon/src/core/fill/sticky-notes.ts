import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled sticky-notes core icon. */
const icon = {
    body: '<mask id="cut-sticky-notes" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M21 15.5L15.5 15.5L15.5 21" stroke="#000"/></mask><g mask="url(#cut-sticky-notes)"><path vector-effect="non-scaling-stroke" d="M8 6.5L19.5 6.5A1.5 1.5 0 0 1 21 8L21 15.5L15.5 21L8 21A1.5 1.5 0 0 1 6.5 19.5L6.5 8A1.5 1.5 0 0 1 8 6.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M3 17.5L3 5A1.5 1.5 0 0 1 4.5 3.5L17 3.5"/>',
} satisfies IconDrawing;

export default icon;
