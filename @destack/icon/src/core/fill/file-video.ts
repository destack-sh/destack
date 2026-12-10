import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled file-video core icon. */
const icon = {
    body: '<mask id="cut-file-video" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M14 2.5L14 7L18.5 7" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M10.1 11L10.1 17L14.9 14L10.1 11Z" stroke="#000"/></mask><g mask="url(#cut-file-video)"><path vector-effect="non-scaling-stroke" d="M5.5 2.5L14 2.5L18.5 7L18.5 21.5L5.5 21.5L5.5 2.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
