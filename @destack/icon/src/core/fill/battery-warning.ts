import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled battery-warning core icon. */
const icon = {
    body: '<mask id="cut-battery-warning" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M11 9L11 12.25" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M11.9 14.75A0.9 0.9 0 1 1 10.1 14.75A0.9 0.9 0 1 1 11.9 14.75Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-battery-warning)"><path vector-effect="non-scaling-stroke" d="M4 7L18 7A1.5 1.5 0 0 1 19.5 8.5L19.5 15.5A1.5 1.5 0 0 1 18 17L4 17A1.5 1.5 0 0 1 2.5 15.5L2.5 8.5A1.5 1.5 0 0 1 4 7Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M22 10.5L22 13.5"/>',
} satisfies IconDrawing;

export default icon;
