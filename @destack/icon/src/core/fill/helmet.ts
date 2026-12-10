import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled helmet core icon. */
const icon = {
    body: '<mask id="cut-helmet" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M11 10L20.5 10L20.5 14.5L12.5 14.5A1.5 1.5 0 0 1 11 13L11 10Z" stroke="#000"/></mask><g mask="url(#cut-helmet)"><path vector-effect="non-scaling-stroke" d="M3.5 18.5C3 10.5 7 4.5 13 4.5C17.5 4.5 20.5 8 20.5 12.5L20.5 16.5A2 2 0 0 1 18.5 18.5L3.5 18.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
