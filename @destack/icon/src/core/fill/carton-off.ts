import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled carton-off core icon. */
const icon = {
    body: '<mask id="cut-carton-off" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M-0.54 3L21 24.54L24.54 21L3 -0.54Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-carton-off)"><mask id="cut-carton" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M5.5 9L18.5 9" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M8 5L16 5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M9.5 12L14.5 12A1 1 0 0 1 15.5 13L15.5 16.5A1 1 0 0 1 14.5 17.5L9.5 17.5A1 1 0 0 1 8.5 16.5L8.5 13A1 1 0 0 1 9.5 12Z" stroke="#000"/></mask><g mask="url(#cut-carton)"><path vector-effect="non-scaling-stroke" d="M8 2.5L16 2.5L16 5L18.5 9L18.5 21.5L5.5 21.5L5.5 9L8 5L8 2.5Z" fill="currentColor"/></g></g><path vector-effect="non-scaling-stroke" d="M3 3l18 18"/>',
} satisfies IconDrawing;

export default icon;
