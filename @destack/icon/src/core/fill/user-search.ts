import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled user-search core icon. */
const icon = {
    body: '<mask id="cut-user-search" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M22.75 17.75a5 5 0 1 1 -10 0a5 5 0 1 1 10 0Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-user-search)"><path vector-effect="non-scaling-stroke" d="M15.75 8A3.75 3.75 0 1 1 8.25 8A3.75 3.75 0 1 1 15.75 8Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M5 20.5C5.75 16.75 8.5 14.75 12 14.75C15.5 14.75 18.25 16.75 19 20.5" fill="currentColor"/></g><g transform="translate(17.75 17.75) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M17 10.5A6.5 6.5 0 1 1 4 10.5A6.5 6.5 0 1 1 17 10.5Z"/><path vector-effect="non-scaling-stroke" d="M15.25 15.25L20.5 20.5"/></g>',
} satisfies IconDrawing;

export default icon;
