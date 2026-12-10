import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled milk core icon. */
const icon = {
    body: '<mask id="cut-milk" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M6.5 9.5L17.5 9.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M8.5 5.5L15.5 5.5" stroke="#000"/></mask><g mask="url(#cut-milk)"><path vector-effect="non-scaling-stroke" d="M8.5 2.5L15.5 2.5L15.5 5.5L17.5 9.5L17.5 21.5L6.5 21.5L6.5 9.5L8.5 5.5L8.5 2.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
