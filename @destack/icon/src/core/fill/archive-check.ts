import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled archive-check core icon. */
const icon = {
    body: '<mask id="cut-archive-check" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M22.75 17.75a5 5 0 1 1 -10 0a5 5 0 1 1 10 0Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-archive-check)"><mask id="cut-archive" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10 12.5L14 12.5" stroke="#000"/></mask><g mask="url(#cut-archive)"><path vector-effect="non-scaling-stroke" d="M3.5 4L20.5 4A1 1 0 0 1 21.5 5L21.5 7.5A1 1 0 0 1 20.5 8.5L3.5 8.5A1 1 0 0 1 2.5 7.5L2.5 5A1 1 0 0 1 3.5 4Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M4 8.5L4 19A1.5 1.5 0 0 0 5.5 20.5L18.5 20.5A1.5 1.5 0 0 0 20 19L20 8.5" fill="currentColor"/></g></g><g transform="translate(17.75 17.75) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M5 12.5L9.5 17L19 7.5"/></g>',
} satisfies IconDrawing;

export default icon;
