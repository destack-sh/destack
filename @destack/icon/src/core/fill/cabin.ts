import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled cabin core icon. */
const icon = {
    body: '<mask id="cut-cabin" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M4.5 13.5L8.5 13.5M4.5 17L8.5 17M15.5 13.5L19.5 13.5M15.5 17L19.5 17" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M10 20.5L10 14.5L14 14.5L14 20.5" stroke="#000"/></mask><g mask="url(#cut-cabin)"><path vector-effect="non-scaling-stroke" d="M4.5 9.5L4.5 20.5L19.5 20.5L19.5 9.5" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M2.5 11L12 4L21.5 11"/><path vector-effect="non-scaling-stroke" d="M16.5 5L16.5 8.5"/>',
} satisfies IconDrawing;

export default icon;
