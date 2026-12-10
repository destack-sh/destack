import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled trash-off core icon. */
const icon = {
    body: '<mask id="cut-trash-off" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M-0.54 3L21 24.54L24.54 21L3 -0.54Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-trash-off)"><mask id="cut-trash" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10 10.5L10 17M14 10.5L14 17" stroke="#000"/></mask><g mask="url(#cut-trash)"><path vector-effect="non-scaling-stroke" d="M5.5 6.5L6.5 19.5A1.5 1.5 0 0 0 8 21L16 21A1.5 1.5 0 0 0 17.5 19.5L18.5 6.5" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M3.5 6.5L20.5 6.5"/><path vector-effect="non-scaling-stroke" d="M9 6.5L9 4.5A1 1 0 0 1 10 3.5L14 3.5A1 1 0 0 1 15 4.5L15 6.5"/></g><path vector-effect="non-scaling-stroke" d="M3 3l18 18"/>',
} satisfies IconDrawing;

export default icon;
