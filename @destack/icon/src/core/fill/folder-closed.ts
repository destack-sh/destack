import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled folder-closed core icon. */
const icon = {
    body: '<mask id="cut-folder-closed" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M2.5 10.5L21.5 10.5" stroke="#000"/></mask><g mask="url(#cut-folder-closed)"><path vector-effect="non-scaling-stroke" d="M2.5 6.5A1.5 1.5 0 0 1 4 5L9 5L11 7.5L20 7.5A1.5 1.5 0 0 1 21.5 9L21.5 18.5A1.5 1.5 0 0 1 20 20L4 20A1.5 1.5 0 0 1 2.5 18.5L2.5 6.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
