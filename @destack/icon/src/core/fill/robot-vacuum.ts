import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled robot-vacuum core icon. */
const icon = {
    body: '<mask id="cut-robot-vacuum" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M5.94 8.5A7 7 0 0 1 18.06 8.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M13.5 13.5A1.5 1.5 0 1 1 10.5 13.5A1.5 1.5 0 1 1 13.5 13.5Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-robot-vacuum)"><path vector-effect="non-scaling-stroke" d="M21.5 12A9.5 9.5 0 1 1 2.5 12A9.5 9.5 0 1 1 21.5 12Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
