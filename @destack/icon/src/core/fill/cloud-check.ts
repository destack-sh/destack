import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled cloud-check core icon. */
const icon = {
    body: '<mask id="cut-cloud-check" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M22.75 17.75a5 5 0 1 1 -10 0a5 5 0 1 1 10 0Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-cloud-check)"><path vector-effect="non-scaling-stroke" d="M7 18.5A4.5 4.5 0 0 1 6.4 9.54A6 6 0 0 1 17.9 11A3.75 3.75 0 0 1 17.25 18.5L7 18.5Z" fill="currentColor"/></g><g transform="translate(17.75 17.75) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M5 12.5L9.5 17L19 7.5"/></g>',
} satisfies IconDrawing;

export default icon;
