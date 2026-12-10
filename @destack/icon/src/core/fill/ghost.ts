import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled ghost core icon. */
const icon = {
    body: '<mask id="cut-ghost" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10.6 10.5A1.1 1.1 0 1 1 8.4 10.5A1.1 1.1 0 1 1 10.6 10.5L10.6 10.5ZM15.6 10.5A1.1 1.1 0 1 1 13.4 10.5A1.1 1.1 0 1 1 15.6 10.5L15.6 10.5Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-ghost)"><path vector-effect="non-scaling-stroke" d="M5 21L5 10A7 7 0 0 1 19 10L19 21L16.67 19.25L14.33 21L12 19.25L9.67 21L7.33 19.25L5 21Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
