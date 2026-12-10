import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled toggle-right core icon. */
const icon = {
    body: '<mask id="cut-toggle-right" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M18.75 12A2.75 2.75 0 1 1 13.25 12A2.75 2.75 0 1 1 18.75 12Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-toggle-right)"><path vector-effect="non-scaling-stroke" d="M8 6.5L16 6.5A5.5 5.5 0 0 1 21.5 12L21.5 12A5.5 5.5 0 0 1 16 17.5L8 17.5A5.5 5.5 0 0 1 2.5 12L2.5 12A5.5 5.5 0 0 1 8 6.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
