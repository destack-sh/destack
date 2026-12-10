import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled calendar-list core icon. */
const icon = {
    body: '<mask id="cut-calendar-list" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M3.5 10L20.5 10" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M8.5 13.5A1 1 0 1 1 6.5 13.5A1 1 0 1 1 8.5 13.5Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M8.5 17A1 1 0 1 1 6.5 17A1 1 0 1 1 8.5 17Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10.5 13.5L16.5 13.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M10.5 17L16.5 17" stroke="#000"/></mask><g mask="url(#cut-calendar-list)"><path vector-effect="non-scaling-stroke" d="M5 5L19 5A1.5 1.5 0 0 1 20.5 6.5L20.5 19A1.5 1.5 0 0 1 19 20.5L5 20.5A1.5 1.5 0 0 1 3.5 19L3.5 6.5A1.5 1.5 0 0 1 5 5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M8 3L8 7"/><path vector-effect="non-scaling-stroke" d="M16 3L16 7"/>',
} satisfies IconDrawing;

export default icon;
