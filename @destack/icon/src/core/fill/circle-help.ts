import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled circle-help core icon. */
const icon = {
    body: '<mask id="cut-circle-help" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M9.5 9.5A2.5 2.5 0 1 1 13 11.8C12.4 12.1 12 12.7 12 13.4L12 14" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M13 17A1 1 0 1 1 11 17A1 1 0 1 1 13 17Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-circle-help)"><path vector-effect="non-scaling-stroke" d="M20.5 12A8.5 8.5 0 1 1 3.5 12A8.5 8.5 0 1 1 20.5 12Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
