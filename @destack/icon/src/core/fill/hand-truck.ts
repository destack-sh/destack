import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled hand-truck core icon. */
const icon = {
    body: '<mask id="cut-hand-truck" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10.5 19.5A2 2 0 1 1 6.5 19.5A2 2 0 1 1 10.5 19.5Z" fill="#000" stroke="#000" stroke-width="4.5"/></mask><g mask="url(#cut-hand-truck)"><path vector-effect="non-scaling-stroke" d="M11 8.5L18.5 8.5A1 1 0 0 1 19.5 9.5L19.5 17L10 17L10 9.5A1 1 0 0 1 11 8.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M10.5 19.5A2 2 0 1 1 6.5 19.5A2 2 0 1 1 10.5 19.5Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M5.5 3L8 3L8 17L20.5 17"/>',
} satisfies IconDrawing;

export default icon;
