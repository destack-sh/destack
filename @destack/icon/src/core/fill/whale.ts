import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled whale core icon. */
const icon = {
    body: '<mask id="cut-whale" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M8.3 12.75A0.8 0.8 0 1 1 6.7 12.75A0.8 0.8 0 1 1 8.3 12.75Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M3.5 16C6 17.25 10 17.25 13 16" stroke="#000"/></mask><g mask="url(#cut-whale)"><path vector-effect="non-scaling-stroke" d="M3 13.5C3 17 6 19.5 11 19.5C15.5 19.5 18.5 17 19.5 14L21.5 11.5C21.9 11 21.5 10.25 20.9 10.5L18 11.5C17 9.5 15 8.5 12.5 8.5L8 8.5C5 8.5 3 10.5 3 13.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M11 8.5L11 6"/><path vector-effect="non-scaling-stroke" d="M11 6C10.5 4.75 9.25 4 8 4"/><path vector-effect="non-scaling-stroke" d="M11 6C11.5 4.75 12.75 4 14 4"/>',
} satisfies IconDrawing;

export default icon;
