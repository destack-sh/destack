import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled dinosaur core icon. */
const icon = {
    body: '<mask id="cut-dinosaur" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M19.35 4.75A0.6 0.6 0 1 1 18.15 4.75A0.6 0.6 0 1 1 19.35 4.75Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-dinosaur)"><path vector-effect="non-scaling-stroke" d="M3 15.5C3 13 5.5 10.5 9.5 10.5C12 10.5 13.25 11.25 14.5 10L16.5 4.5C17 3.25 20 3.25 20.5 4.75C20.75 5.5 20.25 6 19.5 6L18.5 6L17.5 12C17.25 14.5 16 16 14 16.5L14 19.5L12 19.5L12 16.5L8.5 16.5L8.5 19.5L6.5 19.5L6.5 16C5 15.75 4 16.25 3 15.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
