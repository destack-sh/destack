import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled ruler-dimension-line core icon. */
const icon = {
    body: '<mask id="cut-ruler-dimension-line" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M7.5 12.5L7.5 15.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M11.5 12.5L11.5 14.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M15.5 12.5L15.5 15.5" stroke="#000"/></mask><g mask="url(#cut-ruler-dimension-line)"><path vector-effect="non-scaling-stroke" d="M4.5 12.5L19.5 12.5A1 1 0 0 1 20.5 13.5L20.5 19.5A1 1 0 0 1 19.5 20.5L4.5 20.5A1 1 0 0 1 3.5 19.5L3.5 13.5A1 1 0 0 1 4.5 12.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M3.5 4L3.5 9"/><path vector-effect="non-scaling-stroke" d="M20.5 4L20.5 9"/><path vector-effect="non-scaling-stroke" d="M3.5 6.5L20.5 6.5"/>',
} satisfies IconDrawing;

export default icon;
