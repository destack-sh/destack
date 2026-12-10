import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled archive-x core icon. */
const icon = {
    body: '<mask id="cut-archive-x" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><g stroke="#000"><g transform="translate(12 16.25) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M7 7L17 17M17 7L7 17"/></g></g></mask><g mask="url(#cut-archive-x)"><mask id="cut-archive" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10 12.5L14 12.5" stroke="#000"/></mask><g mask="url(#cut-archive)"><path vector-effect="non-scaling-stroke" d="M3.5 4L20.5 4A1 1 0 0 1 21.5 5L21.5 7.5A1 1 0 0 1 20.5 8.5L3.5 8.5A1 1 0 0 1 2.5 7.5L2.5 5A1 1 0 0 1 3.5 4Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M4 8.5L4 19A1.5 1.5 0 0 0 5.5 20.5L18.5 20.5A1.5 1.5 0 0 0 20 19L20 8.5" fill="currentColor"/></g></g>',
} satisfies IconDrawing;

export default icon;
