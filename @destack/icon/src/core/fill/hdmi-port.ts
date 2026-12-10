import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled hdmi-port core icon. */
const icon = {
    body: '<mask id="cut-hdmi-port" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M7.5 12.5L16.5 12.5" stroke="#000"/></mask><g mask="url(#cut-hdmi-port)"><path vector-effect="non-scaling-stroke" d="M3 8L21 8L21 13L18 17L6 17L3 13L3 8Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
