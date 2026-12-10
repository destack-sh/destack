import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled calendar-fold core icon. */
const icon = {
    body: '<mask id="cut-calendar-fold" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M3.5 10L20.5 10" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M15.5 20.5L15.5 16A1 1 0 0 1 16.5 15L20.5 15" stroke="#000"/></mask><g mask="url(#cut-calendar-fold)"><path vector-effect="non-scaling-stroke" d="M20.5 15L20.5 6.5A1.5 1.5 0 0 0 19 5L5 5A1.5 1.5 0 0 0 3.5 6.5L3.5 19A1.5 1.5 0 0 0 5 20.5L15.5 20.5L20.5 15Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M8 3L8 7"/><path vector-effect="non-scaling-stroke" d="M16 3L16 7"/>',
} satisfies IconDrawing;

export default icon;
