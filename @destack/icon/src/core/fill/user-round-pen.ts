import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled user-round-pen core icon. */
const icon = {
    body: '<mask id="cut-user-round-pen" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M22.75 17.75a5 5 0 1 1 -10 0a5 5 0 1 1 10 0Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-user-round-pen)"><path vector-effect="non-scaling-stroke" d="M16.25 8.25A4.25 4.25 0 1 1 7.75 8.25A4.25 4.25 0 1 1 16.25 8.25ZM4.5 20.5A7.5 7.5 0 0 1 19.5 20.5" fill="currentColor"/></g><g transform="translate(17.75 17.75) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M17 3.5A2.12 2.12 0 0 1 20 6.5L8.5 18L4 19.5L5.5 15L17 3.5Z"/></g>',
} satisfies IconDrawing;

export default icon;
