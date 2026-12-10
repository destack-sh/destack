import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled squares-exclude core icon. */
const icon = {
    body: '<mask id="cut-squares-exclude" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M9.5 9.5L14.5 9.5L14.5 14.5L9.5 14.5L9.5 9.5Z" stroke="#000"/></mask><g mask="url(#cut-squares-exclude)"><path vector-effect="non-scaling-stroke" d="M5 3.5L13 3.5A1.5 1.5 0 0 1 14.5 5L14.5 9.5L19 9.5A1.5 1.5 0 0 1 20.5 11L20.5 19A1.5 1.5 0 0 1 19 20.5L11 20.5A1.5 1.5 0 0 1 9.5 19L9.5 14.5L5 14.5A1.5 1.5 0 0 1 3.5 13L3.5 5A1.5 1.5 0 0 1 5 3.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
