import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled face-heart-eyes core icon. */
const icon = {
    body: '<mask id="cut-face-heart-eyes" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M9 11.75L7.4 10.15A1.1 1.1 0 0 1 9 8.65A1.1 1.1 0 0 1 10.6 10.15L9 11.75Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M15 11.75L13.4 10.15A1.1 1.1 0 0 1 15 8.65A1.1 1.1 0 0 1 16.6 10.15L15 11.75Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M9 14.5C9.75 15.25 10.75 15.75 12 15.75C13.25 15.75 14.25 15.25 15 14.5" stroke="#000"/></mask><g mask="url(#cut-face-heart-eyes)"><path vector-effect="non-scaling-stroke" d="M20.5 12A8.5 8.5 0 1 1 3.5 12A8.5 8.5 0 1 1 20.5 12Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
