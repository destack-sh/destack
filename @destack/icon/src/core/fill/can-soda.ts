import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled can-soda core icon. */
const icon = {
    body: '<mask id="cut-can-soda" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M7 6.5L17 6.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M7 18.5L17 18.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M11 5.5L13 5.5" stroke="#000"/></mask><g mask="url(#cut-can-soda)"><path vector-effect="non-scaling-stroke" d="M7 6.5L8 4L16 4L17 6.5L17 19A2.5 2.5 0 0 1 14.5 21.5L9.5 21.5A2.5 2.5 0 0 1 7 19L7 6.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
