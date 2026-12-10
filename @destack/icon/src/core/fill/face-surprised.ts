import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled face-surprised core icon. */
const icon = {
    body: '<mask id="cut-face-surprised" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10 9.75A1 1 0 1 1 8 9.75A1 1 0 1 1 10 9.75Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M16 9.75A1 1 0 1 1 14 9.75A1 1 0 1 1 16 9.75Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M13.75 15A1.75 1.75 0 1 1 10.25 15A1.75 1.75 0 1 1 13.75 15Z" stroke="#000"/></mask><g mask="url(#cut-face-surprised)"><path vector-effect="non-scaling-stroke" d="M20.5 12A8.5 8.5 0 1 1 3.5 12A8.5 8.5 0 1 1 20.5 12Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
