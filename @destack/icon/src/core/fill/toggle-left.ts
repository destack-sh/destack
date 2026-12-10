import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled toggle-left core icon. */
const icon = {
    body: '<mask id="cut-toggle-left" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10.75 12A2.75 2.75 0 1 1 5.25 12A2.75 2.75 0 1 1 10.75 12Z" stroke="#000"/></mask><g mask="url(#cut-toggle-left)"><path vector-effect="non-scaling-stroke" d="M8 6.5L16 6.5A5.5 5.5 0 0 1 21.5 12L21.5 12A5.5 5.5 0 0 1 16 17.5L8 17.5A5.5 5.5 0 0 1 2.5 12L2.5 12A5.5 5.5 0 0 1 8 6.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
