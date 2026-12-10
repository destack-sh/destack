import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled chess-knight core icon. */
const icon = {
    body: '<mask id="cut-chess-knight" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M11.4 7.5A0.9 0.9 0 1 1 9.6 7.5A0.9 0.9 0 1 1 11.4 7.5Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-chess-knight)"><path vector-effect="non-scaling-stroke" d="M8 17.5C8 14 10.5 12.5 10.5 10.5C9 11.25 7.5 11.25 6.5 10.25L6 9L10.5 3.5L12 5C15.5 5 18 8 18 12.5L18 17.5" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M7.5 17.5L16.5 17.5L17.5 20.5L6.5 20.5L7.5 17.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M6 20.5L18 20.5"/>',
} satisfies IconDrawing;

export default icon;
