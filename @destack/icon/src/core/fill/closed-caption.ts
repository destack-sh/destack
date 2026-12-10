import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled closed-caption core icon. */
const icon = {
    body: '<mask id="cut-closed-caption" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10.75 9.25A2.75 2.75 0 1 0 10.75 14.75" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M17.25 9.25A2.75 2.75 0 1 0 17.25 14.75" stroke="#000"/></mask><g mask="url(#cut-closed-caption)"><path vector-effect="non-scaling-stroke" d="M4 5L20 5A1.5 1.5 0 0 1 21.5 6.5L21.5 17.5A1.5 1.5 0 0 1 20 19L4 19A1.5 1.5 0 0 1 2.5 17.5L2.5 6.5A1.5 1.5 0 0 1 4 5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
