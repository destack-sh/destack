import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled washing-machine core icon. */
const icon = {
    body: '<mask id="cut-washing-machine" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M4 7L20 7" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M16.5 14A4.5 4.5 0 1 1 7.5 14A4.5 4.5 0 1 1 16.5 14Z" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M8.15 4.75A0.9 0.9 0 1 1 6.35 4.75A0.9 0.9 0 1 1 8.15 4.75ZM10.9 4.75A0.9 0.9 0 1 1 9.1 4.75A0.9 0.9 0 1 1 10.9 4.75Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-washing-machine)"><path vector-effect="non-scaling-stroke" d="M6 2.5L18 2.5A2 2 0 0 1 20 4.5L20 19.5A2 2 0 0 1 18 21.5L6 21.5A2 2 0 0 1 4 19.5L4 4.5A2 2 0 0 1 6 2.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
