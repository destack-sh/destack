import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled face-crying core icon. */
const icon = {
    body: '<mask id="cut-face-crying" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10 9.75A1 1 0 1 1 8 9.75A1 1 0 1 1 10 9.75Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M16 9.75A1 1 0 1 1 14 9.75A1 1 0 1 1 16 9.75Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M9 16C9.75 15.25 10.75 14.75 12 14.75C13.25 14.75 14.25 15.25 15 16" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M15.75 11.5C16.35 12.4 16.75 13 16.75 13.5A1 1 0 0 1 14.75 13.5C14.75 13 15.15 12.4 15.75 11.5Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-face-crying)"><path vector-effect="non-scaling-stroke" d="M20.5 12A8.5 8.5 0 1 1 3.5 12A8.5 8.5 0 1 1 20.5 12Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
