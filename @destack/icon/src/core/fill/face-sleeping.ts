import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled face-sleeping core icon. */
const icon = {
    body: '<mask id="cut-face-sleeping" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M7.75 10C8.25 10.75 9.5 10.75 10 10" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M14 10C14.5 10.75 15.75 10.75 16.25 10" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M10.5 15L13.5 15" stroke="#000"/></mask><g mask="url(#cut-face-sleeping)"><path vector-effect="non-scaling-stroke" d="M20.5 12A8.5 8.5 0 1 1 3.5 12A8.5 8.5 0 1 1 20.5 12Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
