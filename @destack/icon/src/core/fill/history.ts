import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled history core icon. */
const icon = {
    body: '<mask id="cut-history" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M12 8L12 12L15 13.75" stroke="#000"/></mask><g mask="url(#cut-history)"><path vector-effect="non-scaling-stroke" d="M4.5 12A7.5 7.5 180 1 0 6.7 6.7L4.5 9" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M4.5 5L4.5 9L8.5 9"/>',
} satisfies IconDrawing;

export default icon;
