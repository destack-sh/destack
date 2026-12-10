import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled traffic-cone core icon. */
const icon = {
    body: '<mask id="cut-traffic-cone" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M8.1 10.5L15.9 10.5M6.95 14.75L17.05 14.75" stroke="#000"/></mask><g mask="url(#cut-traffic-cone)"><path vector-effect="non-scaling-stroke" d="M9.75 4.25L5.25 20L18.75 20L14.25 4.25A1 1 0 0 0 13.3 3.5L10.7 3.5A1 1 0 0 0 9.75 4.25Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M3 20.5L21 20.5"/>',
} satisfies IconDrawing;

export default icon;
