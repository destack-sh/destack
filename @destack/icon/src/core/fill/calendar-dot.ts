import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled calendar-dot core icon. */
const icon = {
    body: '<mask id="cut-calendar-dot" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M22.75 6a4.75 4.75 0 1 1 -9.5 0a4.75 4.75 0 1 1 9.5 0Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-calendar-dot)"><mask id="cut-calendar" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M3.5 10L20.5 10" stroke="#000"/></mask><g mask="url(#cut-calendar)"><path vector-effect="non-scaling-stroke" d="M5 5L19 5A1.5 1.5 0 0 1 20.5 6.5L20.5 19A1.5 1.5 0 0 1 19 20.5L5 20.5A1.5 1.5 0 0 1 3.5 19L3.5 6.5A1.5 1.5 0 0 1 5 5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M8 3L8 7M16 3L16 7"/></g><path vector-effect="non-scaling-stroke" d="M21 6a3 3 0 1 1 -6 0a3 3 0 1 1 6 0Z" fill="currentColor" stroke="none"/>',
} satisfies IconDrawing;

export default icon;
