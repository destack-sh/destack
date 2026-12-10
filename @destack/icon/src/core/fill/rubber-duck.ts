import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled rubber-duck core icon. */
const icon = {
    body: '<mask id="cut-rubber-duck" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M16.75 7.75L20.5 7.75L19.25 9.75L17 9.75" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M14.9 7.5A0.9 0.9 0 1 1 13.1 7.5A0.9 0.9 0 1 1 14.9 7.5Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M9.5 15C11 16 13.5 16 15 14.5" stroke="#000"/></mask><g mask="url(#cut-rubber-duck)"><path vector-effect="non-scaling-stroke" d="M3.5 13C3.5 17 6.5 19.5 11.5 19.5L14.5 19.5C18 19.5 20.5 17 20.5 14C20.5 12 19.5 10.75 17.5 10.5C18 7 16 4.5 13 4.5C10 4.5 8.5 6.5 8.5 9.5C8.5 10.5 8.75 11.25 9.25 12C7.5 13 5 12 3.5 13Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
