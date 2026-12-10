import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled boxing-glove core icon. */
const icon = {
    body: '<mask id="cut-boxing-glove" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M7.5 9.25A2.5 2.5 0 0 0 7.5 14.25L13 14.25" stroke="#000"/></mask><g mask="url(#cut-boxing-glove)"><path vector-effect="non-scaling-stroke" d="M7.5 15.5L7.5 8A5 5 0 0 1 12.5 3L14 3A5 5 0 0 1 19 8L19 12.5A3 3 0 0 1 16 15.5L7.5 15.5Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M8.5 15.5L17.5 15.5L17.5 19.5A1 1 0 0 1 16.5 20.5L9.5 20.5A1 1 0 0 1 8.5 19.5L8.5 15.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
