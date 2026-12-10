import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled flag-check core icon. */
const icon = {
    body: '<mask id="cut-flag-check" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M22.75 17.75a5 5 0 1 1 -10 0a5 5 0 1 1 10 0Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-flag-check)"><path vector-effect="non-scaling-stroke" d="M5 4L18 4L15.5 8.5L18 13L5 13" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M5 21.5L5 3.5"/></g><g transform="translate(17.75 17.75) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M5 12.5L9.5 17L19 7.5"/></g>',
} satisfies IconDrawing;

export default icon;
