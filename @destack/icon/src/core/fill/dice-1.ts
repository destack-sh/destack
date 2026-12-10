import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled dice-1 core icon. */
const icon = {
    body: '<mask id="cut-dice-1" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M13.25 12A1.25 1.25 0 1 1 10.75 12A1.25 1.25 0 1 1 13.25 12Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-dice-1)"><path vector-effect="non-scaling-stroke" d="M6 3.5L18 3.5A2.5 2.5 0 0 1 20.5 6L20.5 18A2.5 2.5 0 0 1 18 20.5L6 20.5A2.5 2.5 0 0 1 3.5 18L3.5 6A2.5 2.5 0 0 1 6 3.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
