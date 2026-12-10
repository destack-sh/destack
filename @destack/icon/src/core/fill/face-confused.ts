import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled face-confused core icon. */
const icon = {
    body: '<mask id="cut-face-confused" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10 9.75A1 1 0 1 1 8 9.75A1 1 0 1 1 10 9.75Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M16 9.75A1 1 0 1 1 14 9.75A1 1 0 1 1 16 9.75Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M9 15.5C10 14.75 11 15.25 12 15.5C13 15.75 14 16.25 15 15.5" stroke="#000"/></mask><g mask="url(#cut-face-confused)"><path vector-effect="non-scaling-stroke" d="M20.5 12A8.5 8.5 0 1 1 3.5 12A8.5 8.5 0 1 1 20.5 12Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
