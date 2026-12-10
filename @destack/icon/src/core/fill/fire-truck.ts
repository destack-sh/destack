import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled fire-truck core icon. */
const icon = {
    body: '<mask id="cut-fire-truck" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M14 11L18 11L21.5 14.5L21.5 17.5L19 17.5" fill="#000" stroke="#000" stroke-width="4.5"/><path vector-effect="non-scaling-stroke" d="M2.5 6.5L13.5 4" fill="#000" stroke="#000" stroke-width="4.5"/></mask><g mask="url(#cut-fire-truck)"><path vector-effect="non-scaling-stroke" d="M5 17.5L2.5 17.5L2.5 9.5L14 9.5L14 17.5" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M14 11L18 11L21.5 14.5L21.5 17.5L19 17.5" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M2.5 6.5L13.5 4" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M9 17.5L15 17.5"/><path vector-effect="non-scaling-stroke" d="M4 9.5L3.5 6.25M7.5 9.5L7 5.5M11 9.5L10.5 4.75"/><path vector-effect="non-scaling-stroke" d="M9 17.5A2 2 0 1 1 5 17.5A2 2 0 1 1 9 17.5Z"/><path vector-effect="non-scaling-stroke" d="M19 17.5A2 2 0 1 1 15 17.5A2 2 0 1 1 19 17.5Z"/>',
} satisfies IconDrawing;

export default icon;
