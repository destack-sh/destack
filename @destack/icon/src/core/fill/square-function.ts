import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled square-function core icon. */
const icon = {
    body: '<mask id="cut-square-function" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M9.5 17C11 17 11.5 16 11.75 14.5L12.75 8.5C13 7 13.5 6 15 6" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M9.5 11.5L14.5 11.5" stroke="#000"/></mask><g mask="url(#cut-square-function)"><path vector-effect="non-scaling-stroke" d="M5 3.5L19 3.5A1.5 1.5 0 0 1 20.5 5L20.5 19A1.5 1.5 0 0 1 19 20.5L5 20.5A1.5 1.5 0 0 1 3.5 19L3.5 5A1.5 1.5 0 0 1 5 3.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
