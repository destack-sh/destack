import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled mountain-snow core icon. */
const icon = {
    body: '<mask id="cut-mountain-snow" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M6.5 13C7.5 13.75 8.25 13.75 9 13C9.75 12.25 10.5 12.25 11.5 13" stroke="#000"/></mask><g mask="url(#cut-mountain-snow)"><path vector-effect="non-scaling-stroke" d="M2.5 20.5L9 8L13 15.5L15.5 11.5L21.5 20.5L2.5 20.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
