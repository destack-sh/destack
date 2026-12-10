import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled file-diff core icon. */
const icon = {
    body: '<mask id="cut-file-diff" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M14 2.5L14 7L18.5 7" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M12 10L12 15" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M9.5 12.5L14.5 12.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M9.5 17.5L14.5 17.5" stroke="#000"/></mask><g mask="url(#cut-file-diff)"><path vector-effect="non-scaling-stroke" d="M5.5 2.5L14 2.5L18.5 7L18.5 21.5L5.5 21.5L5.5 2.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
