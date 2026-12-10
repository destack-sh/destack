import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled wind-sock core icon. */
const icon = {
    body: '<mask id="cut-wind-sock" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M9.5 5.15L9.5 11.85M14.5 5.85L14.5 11.15" stroke="#000"/></mask><g mask="url(#cut-wind-sock)"><path vector-effect="non-scaling-stroke" d="M4.5 4.5L19.5 6.5L19.5 10.5L4.5 12.5" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M4.5 21.5L4.5 3"/>',
} satisfies IconDrawing;

export default icon;
