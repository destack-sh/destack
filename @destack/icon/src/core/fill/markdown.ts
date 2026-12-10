import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled markdown core icon. */
const icon = {
    body: '<mask id="cut-markdown" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M6 15L6 9L8.5 12L11 9L11 15" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M16.5 9L16.5 15" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M14.5 13L16.5 15L18.5 13" stroke="#000"/></mask><g mask="url(#cut-markdown)"><path vector-effect="non-scaling-stroke" d="M4 5.5L20 5.5A1.5 1.5 0 0 1 21.5 7L21.5 17A1.5 1.5 0 0 1 20 18.5L4 18.5A1.5 1.5 0 0 1 2.5 17L2.5 7A1.5 1.5 0 0 1 4 5.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
