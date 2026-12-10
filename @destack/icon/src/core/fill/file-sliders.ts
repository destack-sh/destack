import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled file-sliders core icon. */
const icon = {
    body: '<mask id="cut-file-sliders" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M14 2.5L14 7L18.5 7" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M8.5 12.5L15.5 12.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M8.5 17L15.5 17" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M10.5 11L10.5 14" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M13.5 15.5L13.5 18.5" stroke="#000"/></mask><g mask="url(#cut-file-sliders)"><path vector-effect="non-scaling-stroke" d="M5.5 2.5L14 2.5L18.5 7L18.5 21.5L5.5 21.5L5.5 2.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
