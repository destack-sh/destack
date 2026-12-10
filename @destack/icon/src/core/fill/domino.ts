import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled domino core icon. */
const icon = {
    body: '<mask id="cut-domino" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M7 12L17 12" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M13.1 7.25A1.1 1.1 0 1 1 10.9 7.25A1.1 1.1 0 1 1 13.1 7.25L13.1 7.25Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10.75 14.5A1 1 0 1 1 8.75 14.5A1 1 0 1 1 10.75 14.5Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M13 16.75A1 1 0 1 1 11 16.75A1 1 0 1 1 13 16.75Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M15.25 19A1 1 0 1 1 13.25 19A1 1 0 1 1 15.25 19Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-domino)"><path vector-effect="non-scaling-stroke" d="M9 2.5L15 2.5A2 2 0 0 1 17 4.5L17 19.5A2 2 0 0 1 15 21.5L9 21.5A2 2 0 0 1 7 19.5L7 4.5A2 2 0 0 1 9 2.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
