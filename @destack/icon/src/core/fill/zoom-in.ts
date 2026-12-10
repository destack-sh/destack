import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled zoom-in core icon. */
const icon = {
    body: '<mask id="cut-zoom-in" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10.5 7.75L10.5 13.25" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M7.75 10.5L13.25 10.5" stroke="#000"/></mask><g mask="url(#cut-zoom-in)"><path vector-effect="non-scaling-stroke" d="M17 10.5A6.5 6.5 0 1 1 4 10.5A6.5 6.5 0 1 1 17 10.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M15.25 15.25L20.5 20.5"/>',
} satisfies IconDrawing;

export default icon;
