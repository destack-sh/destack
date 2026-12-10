import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled paper-bag core icon. */
const icon = {
    body: '<mask id="cut-paper-bag" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M5.5 7.5L18.5 7.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M15 7.5L15 21.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M15 7.5L18.5 10.5" stroke="#000"/></mask><g mask="url(#cut-paper-bag)"><path vector-effect="non-scaling-stroke" d="M5.5 7.5L7 3.5L17 3.5L18.5 7.5L18.5 20.5A1 1 0 0 1 17.5 21.5L6.5 21.5A1 1 0 0 1 5.5 20.5L5.5 7.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
