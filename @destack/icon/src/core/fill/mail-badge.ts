import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled mail-badge core icon. */
const icon = {
    body: '<mask id="cut-mail-badge" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M3 6.5L12 13L15.84 10.23" stroke="#000"/></mask><g mask="url(#cut-mail-badge)"><path vector-effect="non-scaling-stroke" d="M21.5 9.21L21.5 17.5A1.5 1.5 0 0 1 20 19L4 19A1.5 1.5 0 0 1 2.5 17.5L2.5 6.5A1.5 1.5 0 0 1 4 5L13.36 5" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M21 6A3 3 0 1 1 15 6A3 3 0 1 1 21 6Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
