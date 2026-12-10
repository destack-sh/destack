import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled life-buoy core icon. */
const icon = {
    body: '<mask id="cut-life-buoy" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M15.5 12A3.5 3.5 0 1 1 8.5 12A3.5 3.5 0 1 1 15.5 12Z" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M9.5 9.5L6 6" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M14.5 9.5L18 6" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M9.5 14.5L6 18" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M14.5 14.5L18 18" stroke="#000"/></mask><g mask="url(#cut-life-buoy)"><path vector-effect="non-scaling-stroke" d="M20.5 12A8.5 8.5 0 1 1 3.5 12A8.5 8.5 0 1 1 20.5 12Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
