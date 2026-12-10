import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled towel-rack core icon. */
const icon = {
    body: '<mask id="cut-towel-rack" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M7 9.5L17 9.5" stroke="#000"/></mask><g mask="url(#cut-towel-rack)"><path vector-effect="non-scaling-stroke" d="M7 4.5L7 16.5A1 1 0 0 0 8 17.5L16 17.5A1 1 0 0 0 17 16.5L17 4.5" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M3.5 4.5L20.5 4.5M5 3L5 6M19 3L19 6"/>',
} satisfies IconDrawing;

export default icon;
