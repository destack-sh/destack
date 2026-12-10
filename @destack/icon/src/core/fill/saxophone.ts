import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled saxophone core icon. */
const icon = {
    body: '<mask id="cut-saxophone" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M11.5 9A0.75 0.75 0 1 1 10 9A0.75 0.75 0 1 1 11.5 9ZM11.5 12A0.75 0.75 0 1 1 10 12A0.75 0.75 0 1 1 11.5 12ZM11.5 15A0.75 0.75 0 1 1 10 15A0.75 0.75 0 1 1 11.5 15Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-saxophone)"><path vector-effect="non-scaling-stroke" d="M9 6L9 17A4.5 4.5 0 0 0 18 17L18 12.5L19.5 10.5L14 10.5L15.5 12.5L15.5 17A1.5 1.5 0 0 1 12.5 17L12.5 6L9 6Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M10.75 6L9.5 3L6.5 3"/>',
} satisfies IconDrawing;

export default icon;
