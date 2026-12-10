import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled folder-dot core icon. */
const icon = {
    body: '<mask id="cut-folder-dot" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M22.75 6a4.75 4.75 0 1 1 -9.5 0a4.75 4.75 0 1 1 9.5 0Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-folder-dot)"><path vector-effect="non-scaling-stroke" d="M2.5 6.5A1.5 1.5 0 0 1 4 5L9 5L11 7.5L20 7.5A1.5 1.5 0 0 1 21.5 9L21.5 18.5A1.5 1.5 0 0 1 20 20L4 20A1.5 1.5 0 0 1 2.5 18.5L2.5 6.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M21 6a3 3 0 1 1 -6 0a3 3 0 1 1 6 0Z" fill="currentColor" stroke="none"/>',
} satisfies IconDrawing;

export default icon;
