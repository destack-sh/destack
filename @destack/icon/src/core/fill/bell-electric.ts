import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled bell-electric core icon. */
const icon = {
    body: '<mask id="cut-bell-electric" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M11.5 9.5A1.5 1.5 0 1 1 8.5 9.5A1.5 1.5 0 1 1 11.5 9.5Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-bell-electric)"><path vector-effect="non-scaling-stroke" d="M16.5 9.5A6.5 6.5 0 1 1 3.5 9.5A6.5 6.5 0 1 1 16.5 9.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M7 18L13 18A1 1 0 0 1 14 19L14 20.5A1 1 0 0 1 13 21.5L7 21.5A1 1 0 0 1 6 20.5L6 19A1 1 0 0 1 7 18Z"/><path vector-effect="non-scaling-stroke" d="M10 16L10 18"/><path vector-effect="non-scaling-stroke" d="M14 19.75L18.5 19.75L18.5 11.5"/><path vector-effect="non-scaling-stroke" d="M20.25 9.75A1.75 1.75 0 1 1 16.75 9.75A1.75 1.75 0 1 1 20.25 9.75Z" fill="currentColor" stroke="none"/>',
} satisfies IconDrawing;

export default icon;
