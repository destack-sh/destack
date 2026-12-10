import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled eraser core icon. */
const icon = {
    body: '<mask id="cut-eraser" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M8.5 9L15 15.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M8 20.5L20.5 20.5" stroke="#000"/></mask><g mask="url(#cut-eraser)"><path vector-effect="non-scaling-stroke" d="M8 20.5L3.5 16A1.5 1.5 0 0 1 3.5 13.9L13.9 3.5A1.5 1.5 0 0 1 16 3.5L20.5 8A1.5 1.5 0 0 1 20.5 10.1L10.1 20.5L8 20.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
