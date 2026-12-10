import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled file-box core icon. */
const icon = {
    body: '<mask id="cut-file-box" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><g stroke="#000"><g transform="translate(12 14) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M12 3L20 7.5L20 16.5L12 21L4 16.5L4 7.5L12 3Z"/><path vector-effect="non-scaling-stroke" d="M4 7.5L12 12L20 7.5"/><path vector-effect="non-scaling-stroke" d="M12 12L12 21"/></g></g></mask><g mask="url(#cut-file-box)"><mask id="cut-file" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M14 2.5L14 7L18.5 7" stroke="#000"/></mask><g mask="url(#cut-file)"><path vector-effect="non-scaling-stroke" d="M5.5 2.5L14 2.5L18.5 7L18.5 21.5L5.5 21.5L5.5 2.5Z" fill="currentColor"/></g></g>',
} satisfies IconDrawing;

export default icon;
