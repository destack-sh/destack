import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled newspaper core icon. */
const icon = {
    body: '<mask id="cut-newspaper" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M7 4L7 18.5A2 2 0 0 1 5 20.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M10.5 7.5L17 7.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M10.5 11L17 11" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M10.5 14.5L14.5 14.5" stroke="#000"/></mask><g mask="url(#cut-newspaper)"><path vector-effect="non-scaling-stroke" d="M7 3.5L19.5 3.5A1 1 0 0 1 20.5 4.5L20.5 18.5A2 2 0 0 1 18.5 20.5L5 20.5A2 2 0 0 1 3 18.5L3 9L7 9L7 3.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
