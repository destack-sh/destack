import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled circle-dot core icon. */
const icon = {
    body: '<mask id="cut-circle-dot" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M13.25 12A1.25 1.25 0 1 1 10.75 12A1.25 1.25 0 1 1 13.25 12Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-circle-dot)"><path vector-effect="non-scaling-stroke" d="M20.5 12A8.5 8.5 0 1 1 3.5 12A8.5 8.5 0 1 1 20.5 12Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
