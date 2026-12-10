import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled file-braces core icon. */
const icon = {
    body: '<mask id="cut-file-braces" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><g stroke="#000"><g transform="translate(12 14) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M8 3.5L7 3.5A2 2 0 0 0 5 5.5L5 9.5A2.5 2.5 0 0 1 2.5 12A2.5 2.5 0 0 1 5 14.5L5 18.5A2 2 0 0 0 7 20.5L8 20.5M16 3.5L17 3.5A2 2 0 0 1 19 5.5L19 9.5A2.5 2.5 0 0 0 21.5 12A2.5 2.5 0 0 0 19 14.5L19 18.5A2 2 0 0 1 17 20.5L16 20.5"/></g></g></mask><g mask="url(#cut-file-braces)"><mask id="cut-file" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M14 2.5L14 7L18.5 7" stroke="#000"/></mask><g mask="url(#cut-file)"><path vector-effect="non-scaling-stroke" d="M5.5 2.5L14 2.5L18.5 7L18.5 21.5L5.5 21.5L5.5 2.5Z" fill="currentColor"/></g></g>',
} satisfies IconDrawing;

export default icon;
