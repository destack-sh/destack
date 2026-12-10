import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled cloud-plus core icon. */
const icon = {
    body: '<mask id="cut-cloud-plus" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M22.75 17.75a5 5 0 1 1 -10 0a5 5 0 1 1 10 0Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-cloud-plus)"><path vector-effect="non-scaling-stroke" d="M7 18.5A4.5 4.5 0 0 1 6.4 9.54A6 6 0 0 1 17.9 11A3.75 3.75 0 0 1 17.25 18.5L7 18.5Z" fill="currentColor"/></g><g transform="translate(17.75 17.75) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M12 5L12 19M5 12L19 12"/></g>',
} satisfies IconDrawing;

export default icon;
