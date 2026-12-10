import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled coins core icon. */
const icon = {
    body: '<mask id="cut-coins" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M17.75 15.5A2.25 2.25 0 1 1 13.25 15.5A2.25 2.25 0 1 1 17.75 15.5Z" stroke="#000"/></mask><g mask="url(#cut-coins)"><path vector-effect="non-scaling-stroke" d="M3.5 7C3.5 5.6 6.2 4.5 9.5 4.5C12.8 4.5 15.5 5.6 15.5 7C15.5 8.4 12.8 9.5 9.5 9.5C6.2 9.5 3.5 8.4 3.5 7Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M20.5 15.5A5 5 0 1 1 10.5 15.5A5 5 0 1 1 20.5 15.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M3.5 7L3.5 10.5C3.5 11.9 6.2 13 9.5 13M3.5 10.5L3.5 14C3.5 15.4 6.2 16.5 9.5 16.5M15.5 7L15.5 9.5"/>',
} satisfies IconDrawing;

export default icon;
