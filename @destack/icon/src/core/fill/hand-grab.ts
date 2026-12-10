import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled hand-grab core icon. */
const icon = {
    body: '<mask id="cut-hand-grab" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10.25 9.75L10.25 12.25M13.5 8.5L13.5 11.75M16.75 9L16.75 12.25" stroke="#000"/></mask><g mask="url(#cut-hand-grab)"><path vector-effect="non-scaling-stroke" d="M9 21.5L9 19.25C5.75 18 3.5 15.75 3.5 13L3.5 12.75A1.75 1.75 0 0 1 7 12.75L7 9.75A1.63 1.63 0 0 1 10.25 9.75L10.25 8.5A1.63 1.63 0 0 1 13.5 8.5L13.5 9A1.63 1.63 0 0 1 16.75 9L16.75 10.5A1.63 1.63 0 0 1 20 10.5L20 14C20 16.75 18.75 18.5 16.75 19.25L16.75 21.5" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
