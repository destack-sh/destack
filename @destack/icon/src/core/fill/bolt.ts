import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled bolt core icon. */
const icon = {
    body: '<mask id="cut-bolt" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10 9.5L14 10.75M10 12.75L14 14M10 16L14 17.25" stroke="#000"/></mask><g mask="url(#cut-bolt)"><path vector-effect="non-scaling-stroke" d="M8.25 2.5L15.75 2.5A0.75 0.75 0 0 1 16.5 3.25L16.5 5.75A0.75 0.75 0 0 1 15.75 6.5L8.25 6.5A0.75 0.75 0 0 1 7.5 5.75L7.5 3.25A0.75 0.75 0 0 1 8.25 2.5Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M10 6.5L10 19L12 21.5L14 19L14 6.5L10 6.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
