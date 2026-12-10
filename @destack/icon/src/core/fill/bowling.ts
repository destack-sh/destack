import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled bowling core icon. */
const icon = {
    body: '<mask id="cut-bowling" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M6.75 8L9.25 8" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M15.8 14A0.8 0.8 0 1 1 14.2 14A0.8 0.8 0 1 1 15.8 14Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M18.3 13.75A0.8 0.8 0 1 1 16.7 13.75A0.8 0.8 0 1 1 18.3 13.75Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M17.3 16.25A0.8 0.8 0 1 1 15.7 16.25A0.8 0.8 0 1 1 17.3 16.25Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-bowling)"><path vector-effect="non-scaling-stroke" d="M8 3C6.5 3 6 4.5 6.5 6.5L7 8.5C5.5 10.5 4.5 13 5 16.5C5.25 18.5 5.75 20.5 6 20.5L10 20.5C10.25 20.5 10.75 18.5 11 16.5C11.5 13 10.5 10.5 9 8.5L9.5 6.5C10 4.5 9.5 3 8 3Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M21.5 16A5.5 5.5 0 1 1 10.5 16A5.5 5.5 0 1 1 21.5 16Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
