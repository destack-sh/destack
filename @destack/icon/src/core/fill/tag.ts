import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled tag core icon. */
const icon = {
    body: '<mask id="cut-tag" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M9.5 8A1.5 1.5 0 1 1 6.5 8A1.5 1.5 0 1 1 9.5 8Z" stroke="#000"/></mask><g mask="url(#cut-tag)"><path vector-effect="non-scaling-stroke" d="M3 4.5A1.5 1.5 0 0 1 4.5 3L11.9 3L21 12.1A1.5 1.5 0 0 1 21 14.22L14.22 21A1.5 1.5 0 0 1 12.1 21L3 11.9L3 4.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
