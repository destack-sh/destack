import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled face-slightly-frowning core icon. */
const icon = {
    body: '<mask id="cut-face-slightly-frowning" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M9 16.25C9.75 15.5 10.75 15 12 15C13.25 15 14.25 15.5 15 16.25" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M10 9.75A1 1 0 1 1 8 9.75A1 1 0 1 1 10 9.75ZM16 9.75A1 1 0 1 1 14 9.75A1 1 0 1 1 16 9.75Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-face-slightly-frowning)"><path vector-effect="non-scaling-stroke" d="M20.5 12A8.5 8.5 0 1 1 3.5 12A8.5 8.5 0 1 1 20.5 12Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
