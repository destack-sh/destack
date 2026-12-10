import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled candy-cane core icon. */
const icon = {
    body: '<mask id="cut-candy-cane" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M7.5 17.5L10.5 15.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M7.5 13L10.5 11" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M8.25 7.25L10.75 9" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M14.5 7.5L17 5.5" stroke="#000"/></mask><g mask="url(#cut-candy-cane)"><path vector-effect="non-scaling-stroke" d="M7.5 21.5L7.5 8A5 5 0 0 1 17.5 8L17.5 10.5L14.5 10.5L14.5 8A2 2 0 0 0 10.5 8L10.5 21.5L7.5 21.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
