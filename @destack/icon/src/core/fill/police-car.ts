import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled police-car core icon. */
const icon = {
    body: '<mask id="cut-police-car" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M8.4 13.75A0.9 0.9 0 1 1 6.6 13.75A0.9 0.9 0 1 1 8.4 13.75Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M17.4 13.75A0.9 0.9 0 1 1 15.6 13.75A0.9 0.9 0 1 1 17.4 13.75Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-police-car)"><path vector-effect="non-scaling-stroke" d="M5.5 10L18.5 10A2 2 0 0 1 20.5 12L20.5 15.5A2 2 0 0 1 18.5 17.5L5.5 17.5A2 2 0 0 1 3.5 15.5L3.5 12A2 2 0 0 1 5.5 10Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M5.5 10L7.2 6.4A1.5 1.5 0 0 1 8.6 5.5L15.4 5.5A1.5 1.5 0 0 1 16.8 6.4L18.5 10"/><path vector-effect="non-scaling-stroke" d="M6.5 17.5L6.5 20M17.5 17.5L17.5 20"/><path vector-effect="non-scaling-stroke" d="M10.25 2.5L13.75 2.5A0.75 0.75 0 0 1 14.5 3.25L14.5 3.75A0.75 0.75 0 0 1 13.75 4.5L10.25 4.5A0.75 0.75 0 0 1 9.5 3.75L9.5 3.25A0.75 0.75 0 0 1 10.25 2.5Z" fill="currentColor" stroke="none"/>',
} satisfies IconDrawing;

export default icon;
