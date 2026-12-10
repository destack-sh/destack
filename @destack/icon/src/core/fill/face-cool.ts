import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled face-cool core icon. */
const icon = {
    body: '<mask id="cut-face-cool" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M5.5 9L18.5 9L18 10.5C17.75 11.25 17 11.75 16.25 11.75L14.75 11.75C14 11.75 13.25 11.25 13 10.5L12.5 10L11.5 10L11 10.5C10.75 11.25 10 11.75 9.25 11.75L7.75 11.75C7 11.75 6.25 11.25 6 10.5L5.5 9Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M9 14.5C9.75 15.25 10.75 15.75 12 15.75C13.25 15.75 14.25 15.25 15 14.5" stroke="#000"/></mask><g mask="url(#cut-face-cool)"><path vector-effect="non-scaling-stroke" d="M20.5 12A8.5 8.5 0 1 1 3.5 12A8.5 8.5 0 1 1 20.5 12Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
