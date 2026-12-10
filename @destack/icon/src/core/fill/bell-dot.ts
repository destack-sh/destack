import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled bell-dot core icon. */
const icon = {
    body: '<mask id="cut-bell-dot" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M22.75 6a4.75 4.75 0 1 1 -9.5 0a4.75 4.75 0 1 1 9.5 0Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-bell-dot)"><path vector-effect="non-scaling-stroke" d="M4 17.5C5.5 16 6 14.25 6 10A6 6 0 0 1 18 10C18 14.25 18.5 16 20 17.5L4 17.5Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M10 20A2 2 0 0 0 14 20"/></g><path vector-effect="non-scaling-stroke" d="M21 6a3 3 0 1 1 -6 0a3 3 0 1 1 6 0Z" fill="currentColor" stroke="none"/>',
} satisfies IconDrawing;

export default icon;
