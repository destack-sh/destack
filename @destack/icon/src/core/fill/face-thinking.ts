import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled face-thinking core icon. */
const icon = {
    body: '<mask id="cut-face-thinking" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M13.75 7.25L16.25 6.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M10 9.75A1 1 0 1 1 8 9.75A1 1 0 1 1 10 9.75Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M16 9.75A1 1 0 1 1 14 9.75A1 1 0 1 1 16 9.75Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10 15.25C11.25 14.75 12.75 14.75 14.5 15.5" stroke="#000"/></mask><g mask="url(#cut-face-thinking)"><path vector-effect="non-scaling-stroke" d="M20.5 12A8.5 8.5 0 1 1 3.5 12A8.5 8.5 0 1 1 20.5 12Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
