import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled ring core icon. */
const icon = {
    body: '<mask id="cut-ring" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M16.75 15A4.75 4.75 0 1 1 7.25 15A4.75 4.75 0 1 1 16.75 15Z" stroke="#000"/></mask><g mask="url(#cut-ring)"><path vector-effect="non-scaling-stroke" d="M18.5 15A6.5 6.5 0 1 1 5.5 15A6.5 6.5 0 1 1 18.5 15Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M9 4L15 4L17 6.25L12 9.5L7 6.25L9 4Z"/><path vector-effect="non-scaling-stroke" d="M7 6.25L17 6.25"/>',
} satisfies IconDrawing;

export default icon;
