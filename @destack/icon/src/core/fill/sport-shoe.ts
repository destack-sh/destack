import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled sport-shoe core icon. */
const icon = {
    body: '<mask id="cut-sport-shoe" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M8 12L9.5 10.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M10.5 13.5L12 12" stroke="#000"/></mask><g mask="url(#cut-sport-shoe)"><path vector-effect="non-scaling-stroke" d="M2.5 17.5L2.5 10L6.5 9L9.5 12L12.5 11L16.5 13.5L19.5 13.5A2.5 2.5 0 0 1 22 16L22 18L2.5 17.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M2.5 17.5L21.5 17.5L21.5 19.5L2.5 19.5L2.5 17.5Z"/>',
} satisfies IconDrawing;

export default icon;
