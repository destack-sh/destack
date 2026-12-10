import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled folder-archive core icon. */
const icon = {
    body: '<mask id="cut-folder-archive" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><g stroke="#000"><g transform="translate(12 13.25) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M3.5 4L20.5 4A1 1 0 0 1 21.5 5L21.5 7.5A1 1 0 0 1 20.5 8.5L3.5 8.5A1 1 0 0 1 2.5 7.5L2.5 5A1 1 0 0 1 3.5 4Z"/><path vector-effect="non-scaling-stroke" d="M4 8.5L4 19A1.5 1.5 0 0 0 5.5 20.5L18.5 20.5A1.5 1.5 0 0 0 20 19L20 8.5"/><path vector-effect="non-scaling-stroke" d="M10 12.5L14 12.5"/></g></g></mask><g mask="url(#cut-folder-archive)"><path vector-effect="non-scaling-stroke" d="M2.5 6.5A1.5 1.5 0 0 1 4 5L9 5L11 7.5L20 7.5A1.5 1.5 0 0 1 21.5 9L21.5 18.5A1.5 1.5 0 0 1 20 20L4 20A1.5 1.5 0 0 1 2.5 18.5L2.5 6.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
