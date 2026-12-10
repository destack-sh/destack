import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled fox core icon. */
const icon = {
    body: '<mask id="cut-fox" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M3.5 11L8 12.75L12 16L16 12.75L20.5 11M5.5 6.75L5.5 9.5M18.5 6.75L18.5 9.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M10.1 10.75A0.85 0.85 0 1 1 8.4 10.75A0.85 0.85 0 1 1 10.1 10.75ZM15.6 10.75A0.85 0.85 0 1 1 13.9 10.75A0.85 0.85 0 1 1 15.6 10.75ZM13 18.75A1 1 0 1 1 11 18.75A1 1 0 1 1 13 18.75Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-fox)"><path vector-effect="non-scaling-stroke" d="M3.5 3.5L8.5 8L15.5 8L20.5 3.5L20.5 11L18 13.5L12 20.5L6 13.5L3.5 11L3.5 3.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
