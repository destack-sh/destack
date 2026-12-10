import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled slides core icon. */
const icon = {
    body: '<mask id="cut-slides" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M6.25 11.5L14.75 11.5A0.75 0.75 0 0 1 15.5 12.25L15.5 14.75A0.75 0.75 0 0 1 14.75 15.5L6.25 15.5A0.75 0.75 0 0 1 5.5 14.75L5.5 12.25A0.75 0.75 0 0 1 6.25 11.5Z" stroke="#000"/></mask><g mask="url(#cut-slides)"><path vector-effect="non-scaling-stroke" d="M4 7.5L17 7.5A1.5 1.5 0 0 1 18.5 9L18.5 18A1.5 1.5 0 0 1 17 19.5L4 19.5A1.5 1.5 0 0 1 2.5 18L2.5 9A1.5 1.5 0 0 1 4 7.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M5.5 7.5L5.5 6A1.5 1.5 0 0 1 7 4.5L20 4.5A1.5 1.5 0 0 1 21.5 6L21.5 15A1.5 1.5 0 0 1 20 16.5L18.5 16.5"/>',
} satisfies IconDrawing;

export default icon;
