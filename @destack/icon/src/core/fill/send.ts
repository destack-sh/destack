import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled send core icon. */
const icon = {
    body: '<mask id="cut-send" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M21.5 2.5L9.75 13.75" stroke="#000"/></mask><g mask="url(#cut-send)"><path vector-effect="non-scaling-stroke" d="M21.5 2.5L2.5 10.25L9.75 13.75L13.25 21L21.5 2.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
