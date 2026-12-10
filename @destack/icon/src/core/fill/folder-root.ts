import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled folder-root core icon. */
const icon = {
    body: '<mask id="cut-folder-root" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M14 12.5A2 2 0 1 1 10 12.5A2 2 0 1 1 14 12.5Z" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M12 14.5L12 17" stroke="#000"/></mask><g mask="url(#cut-folder-root)"><path vector-effect="non-scaling-stroke" d="M2.5 6.5A1.5 1.5 0 0 1 4 5L9 5L11 7.5L20 7.5A1.5 1.5 0 0 1 21.5 9L21.5 18.5A1.5 1.5 0 0 1 20 20L4 20A1.5 1.5 0 0 1 2.5 18.5L2.5 6.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
