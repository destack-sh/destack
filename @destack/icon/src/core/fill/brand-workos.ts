import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled brand-workos core icon. */
const icon = {
    body: '<mask id="cut-brand-workos" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10.5 8.5L8.5 12L10.5 15.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M13.5 8.5L15.5 12L13.5 15.5" stroke="#000"/></mask><g mask="url(#cut-brand-workos)"><path vector-effect="non-scaling-stroke" d="M7.75 4.5L16.25 4.5L20.5 12L16.25 19.5L7.75 19.5L3.5 12L7.75 4.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
