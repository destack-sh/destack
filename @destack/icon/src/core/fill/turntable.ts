import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled turntable core icon. */
const icon = {
    body: '<mask id="cut-turntable" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M15 12A5 5 0 1 1 5 12A5 5 0 1 1 15 12Z" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M11 12A1 1 0 1 1 9 12A1 1 0 1 1 11 12Z" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M18 8L18 14L15 16" stroke="#000"/></mask><g mask="url(#cut-turntable)"><path vector-effect="non-scaling-stroke" d="M4.5 5L19.5 5A2 2 0 0 1 21.5 7L21.5 17A2 2 0 0 1 19.5 19L4.5 19A2 2 0 0 1 2.5 17L2.5 7A2 2 0 0 1 4.5 5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
