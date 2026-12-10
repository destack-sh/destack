import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled circle-stop core icon. */
const icon = {
    body: '<mask id="cut-circle-stop" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M9.25 9.25L14.75 9.25L14.75 14.75L9.25 14.75L9.25 9.25Z" stroke="#000"/></mask><g mask="url(#cut-circle-stop)"><path vector-effect="non-scaling-stroke" d="M20.5 12A8.5 8.5 0 1 1 3.5 12A8.5 8.5 0 1 1 20.5 12Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
