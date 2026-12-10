import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled spirit-level core icon. */
const icon = {
    body: '<mask id="cut-spirit-level" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10 10.5L14 10.5A1.5 1.5 0 0 1 14 13.5L10 13.5A1.5 1.5 0 0 1 10 10.5ZM5.5 10.5L5.5 13.5M18.5 10.5L18.5 13.5" stroke="#000"/></mask><g mask="url(#cut-spirit-level)"><path vector-effect="non-scaling-stroke" d="M3.5 8.5L20.5 8.5A1 1 0 0 1 21.5 9.5L21.5 14.5A1 1 0 0 1 20.5 15.5L3.5 15.5A1 1 0 0 1 2.5 14.5L2.5 9.5A1 1 0 0 1 3.5 8.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
