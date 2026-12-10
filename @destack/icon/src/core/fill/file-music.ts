import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled file-music core icon. */
const icon = {
    body: '<mask id="cut-file-music" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10.71 17.02A1.38 1.38 0 1 1 7.96 17.02A1.38 1.38 0 1 1 10.71 17.02Z" stroke="#000"/></mask><g mask="url(#cut-file-music)"><path vector-effect="non-scaling-stroke" d="M5.5 2.5L14 2.5L18.5 7L18.5 21.5L5.5 21.5L5.5 2.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M14 2.5L14 7L18.5 7"/><path vector-effect="non-scaling-stroke" d="M10.71 17.02L10.71 9.6L15.66 11.52"/>',
} satisfies IconDrawing;

export default icon;
