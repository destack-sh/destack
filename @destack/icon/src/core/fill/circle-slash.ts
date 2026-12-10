import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled circle-slash core icon. */
const icon = {
    body: '<mask id="cut-circle-slash" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M9 15L15 9" stroke="#000"/></mask><g mask="url(#cut-circle-slash)"><path vector-effect="non-scaling-stroke" d="M20.5 12A8.5 8.5 0 1 1 3.5 12A8.5 8.5 0 1 1 20.5 12Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
