import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled square-user core icon. */
const icon = {
    body: '<mask id="cut-square-user" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M15 10A3 3 0 1 1 9 10A3 3 0 1 1 15 10Z" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M6.5 20.5C7.1 17.6 9.1 15.75 12 15.75C14.9 15.75 16.9 17.6 17.5 20.5" stroke="#000"/></mask><g mask="url(#cut-square-user)"><path vector-effect="non-scaling-stroke" d="M5 3.5L19 3.5A1.5 1.5 0 0 1 20.5 5L20.5 19A1.5 1.5 0 0 1 19 20.5L5 20.5A1.5 1.5 0 0 1 3.5 19L3.5 5A1.5 1.5 0 0 1 5 3.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
