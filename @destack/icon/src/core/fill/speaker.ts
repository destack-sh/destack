import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled speaker core icon. */
const icon = {
    body: '<mask id="cut-speaker" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M15.5 14.5A3.5 3.5 0 1 1 8.5 14.5A3.5 3.5 0 1 1 15.5 14.5Z" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M13.1 7A1.1 1.1 0 1 1 10.9 7A1.1 1.1 0 1 1 13.1 7L13.1 7Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-speaker)"><path vector-effect="non-scaling-stroke" d="M7 2.5L17 2.5A2 2 0 0 1 19 4.5L19 19.5A2 2 0 0 1 17 21.5L7 21.5A2 2 0 0 1 5 19.5L5 4.5A2 2 0 0 1 7 2.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
