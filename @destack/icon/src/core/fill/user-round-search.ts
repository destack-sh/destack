import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled user-round-search core icon. */
const icon = {
    body: '<mask id="cut-user-round-search" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M22.75 17.75a5 5 0 1 1 -10 0a5 5 0 1 1 10 0Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-user-round-search)"><path vector-effect="non-scaling-stroke" d="M16.25 8.25A4.25 4.25 0 1 1 7.75 8.25A4.25 4.25 0 1 1 16.25 8.25ZM4.5 20.5A7.5 7.5 0 0 1 19.5 20.5" fill="currentColor"/></g><g transform="translate(17.75 17.75) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M17 10.5A6.5 6.5 0 1 1 4 10.5A6.5 6.5 0 1 1 17 10.5Z"/><path vector-effect="non-scaling-stroke" d="M15.25 15.25L20.5 20.5"/></g>',
} satisfies IconDrawing;

export default icon;
