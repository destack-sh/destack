import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled face-laughing core icon. */
const icon = {
    body: '<mask id="cut-face-laughing" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M7.75 10C8.25 9 9.5 9 10 10" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M14 10C14.5 9 15.75 9 16.25 10" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M7.5 13L16.5 13A4.5 4.5 0 0 1 7.5 13Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-face-laughing)"><path vector-effect="non-scaling-stroke" d="M20.5 12A8.5 8.5 0 1 1 3.5 12A8.5 8.5 0 1 1 20.5 12Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
