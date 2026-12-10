import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled houses core icon. */
const icon = {
    body: '<mask id="cut-houses" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M7 20.5L7 17L10 17L10 20.5" stroke="#000"/></mask><g mask="url(#cut-houses)"><path vector-effect="non-scaling-stroke" d="M2.5 14L8.5 8L14.5 14L14.5 20.5L2.5 20.5L2.5 14Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M11.5 9.5L15.5 5.5L21.5 11.5L21.5 20.5L16.5 20.5"/>',
} satisfies IconDrawing;

export default icon;
