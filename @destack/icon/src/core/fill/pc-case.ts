import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled pc-case core icon. */
const icon = {
    body: '<mask id="cut-pc-case" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M9 6.5L15 6.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M9 9.5L15 9.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M13.1 16A1.1 1.1 0 1 1 10.9 16A1.1 1.1 0 1 1 13.1 16L13.1 16Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-pc-case)"><path vector-effect="non-scaling-stroke" d="M7.5 2.5L16.5 2.5A1.5 1.5 0 0 1 18 4L18 20A1.5 1.5 0 0 1 16.5 21.5L7.5 21.5A1.5 1.5 0 0 1 6 20L6 4A1.5 1.5 0 0 1 7.5 2.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
