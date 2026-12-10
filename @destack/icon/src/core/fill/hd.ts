import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled hd core icon. */
const icon = {
    body: '<mask id="cut-hd" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M6.5 9L6.5 15" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M10 9L10 15" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M6.5 12L10 12" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M13.5 9L13.5 15L15 15A3 3 0 0 0 15 9L13.5 9Z" stroke="#000"/></mask><g mask="url(#cut-hd)"><path vector-effect="non-scaling-stroke" d="M4 5L20 5A1.5 1.5 0 0 1 21.5 6.5L21.5 17.5A1.5 1.5 0 0 1 20 19L4 19A1.5 1.5 0 0 1 2.5 17.5L2.5 6.5A1.5 1.5 0 0 1 4 5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
