import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled can core icon. */
const icon = {
    body: '<mask id="cut-can" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M4.5 10C4.5 11.65 7.85 13 12 13C16.15 13 19.5 11.65 19.5 10" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M11 10.5L13.5 10.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M13.5 10.5A2 1 0 1 0 17.5 10.5A2 1 0 1 0 13.5 10.5Z" stroke="#000"/></mask><g mask="url(#cut-can)"><path vector-effect="non-scaling-stroke" d="M4.5 10C4.5 8.35 7.85 7 12 7C16.15 7 19.5 8.35 19.5 10L19.5 18C19.5 19.65 16.15 21 12 21C7.85 21 4.5 19.65 4.5 18L4.5 10Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
