import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled cloud-backup core icon. */
const icon = {
    body: '<mask id="cut-cloud-backup" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M22.75 17.75a5 5 0 1 1 -10 0a5 5 0 1 1 10 0Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-cloud-backup)"><path vector-effect="non-scaling-stroke" d="M7 18.5A4.5 4.5 0 0 1 6.4 9.54A6 6 0 0 1 17.9 11A3.75 3.75 0 0 1 17.25 18.5L7 18.5Z" fill="currentColor"/></g><g transform="translate(17.75 17.75) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M4.5 12A7.5 7.5 180 1 0 6.7 6.7L4.5 9M4.5 5L4.5 9L8.5 9"/></g>',
} satisfies IconDrawing;

export default icon;
