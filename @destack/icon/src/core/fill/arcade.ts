import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled arcade core icon. */
const icon = {
    body: '<mask id="cut-arcade" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M8.75 7.75L15.25 7.75A0.75 0.75 0 0 1 16 8.5L16 12.25A0.75 0.75 0 0 1 15.25 13L8.75 13A0.75 0.75 0 0 1 8 12.25L8 8.5A0.75 0.75 0 0 1 8.75 7.75Z" stroke="#000"/></mask><g mask="url(#cut-arcade)"><path vector-effect="non-scaling-stroke" d="M6 21.5L6 4.5A2 2 0 0 1 8 2.5L16 2.5A2 2 0 0 1 18 4.5L18 21.5" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M4.5 15.5L19.5 15.5L19.5 18.5L4.5 18.5L4.5 15.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M6 6L18 6"/><path vector-effect="non-scaling-stroke" d="M8.5 15.5L8.5 14.25"/><path vector-effect="non-scaling-stroke" d="M9.6 13.75A1.1 1.1 0 1 1 7.4 13.75A1.1 1.1 0 1 1 9.6 13.75Z" fill="currentColor" stroke="none"/><path vector-effect="non-scaling-stroke" d="M14.7 17A0.7 0.7 0 1 1 13.3 17A0.7 0.7 0 1 1 14.7 17Z" fill="currentColor" stroke="none"/><path vector-effect="non-scaling-stroke" d="M16.95 17A0.7 0.7 0 1 1 15.55 17A0.7 0.7 0 1 1 16.95 17Z" fill="currentColor" stroke="none"/>',
} satisfies IconDrawing;

export default icon;
