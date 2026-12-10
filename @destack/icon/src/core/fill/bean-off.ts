import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled bean-off core icon. */
const icon = {
    body: '<mask id="cut-bean-off" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M-0.54 3L21 24.54L24.54 21L3 -0.54Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-bean-off)"><mask id="cut-bean" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M7 10.5C7 13.25 9.25 15.5 12.5 15.5" stroke="#000"/></mask><g mask="url(#cut-bean)"><path vector-effect="non-scaling-stroke" d="M9 4.5C6 4.5 3.5 7.25 3.5 11C3.5 16 7.5 19.5 12.5 19.5C17 19.5 20.5 16.5 20.5 13C20.5 10.5 18.75 9.25 16.75 9.25C15 9.25 14.25 8.25 13.75 6.75C13.25 5.25 11.5 4.5 9 4.5Z" fill="currentColor"/></g></g><path vector-effect="non-scaling-stroke" d="M3 3l18 18"/>',
} satisfies IconDrawing;

export default icon;
