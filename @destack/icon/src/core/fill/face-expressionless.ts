import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled face-expressionless core icon. */
const icon = {
    body: '<mask id="cut-face-expressionless" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M7.75 10L10.25 10" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M13.75 10L16.25 10" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M9 15L15 15" stroke="#000"/></mask><g mask="url(#cut-face-expressionless)"><path vector-effect="non-scaling-stroke" d="M20.5 12A8.5 8.5 0 1 1 3.5 12A8.5 8.5 0 1 1 20.5 12Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
