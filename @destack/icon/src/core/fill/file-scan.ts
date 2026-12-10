import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled file-scan core icon. */
const icon = {
    body: '<mask id="cut-file-scan" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><g stroke="#000"><g transform="translate(12 14) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M3 8L3 5A2 2 0 0 1 5 3L8 3M16 3L19 3A2 2 0 0 1 21 5L21 8M21 16L21 19A2 2 0 0 1 19 21L16 21M8 21L5 21A2 2 0 0 1 3 19L3 16"/></g></g></mask><g mask="url(#cut-file-scan)"><mask id="cut-file" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M14 2.5L14 7L18.5 7" stroke="#000"/></mask><g mask="url(#cut-file)"><path vector-effect="non-scaling-stroke" d="M5.5 2.5L14 2.5L18.5 7L18.5 21.5L5.5 21.5L5.5 2.5Z" fill="currentColor"/></g></g>',
} satisfies IconDrawing;

export default icon;
