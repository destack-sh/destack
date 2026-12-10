import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled ice-cream-cone core icon. */
const icon = {
    body: '<mask id="cut-ice-cream-cone" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M9 14.5L15 14.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M10.5 17.5L13.5 17.5" stroke="#000"/></mask><g mask="url(#cut-ice-cream-cone)"><path vector-effect="non-scaling-stroke" d="M6.5 10.5L17.5 10.5L12 21.5L6.5 10.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M6.5 10.5A5.5 5.5 0 0 1 17.5 10.5"/>',
} satisfies IconDrawing;

export default icon;
