import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled cat core icon. */
const icon = {
    body: '<mask id="cut-cat" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M11 15L13 15L12 16L11 15Z" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M9.9 12A0.9 0.9 0 1 1 8.1 12A0.9 0.9 0 1 1 9.9 12ZM15.9 12A0.9 0.9 0 1 1 14.1 12A0.9 0.9 0 1 1 15.9 12Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-cat)"><path vector-effect="non-scaling-stroke" d="M4.5 10L4.5 3.5L8.5 7L15.5 7L19.5 3.5L19.5 10A7.5 7.5 0 0 1 12 20.5A7.5 7.5 0 0 1 4.5 10Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
