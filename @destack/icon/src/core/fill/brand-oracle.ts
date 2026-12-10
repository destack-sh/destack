import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled brand-oracle core icon. */
const icon = {
    body: '<mask id="cut-brand-oracle" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M8.5 10L15.5 10A2 2 0 0 1 15.5 14L8.5 14A2 2 0 0 1 8.5 10Z" stroke="#000"/></mask><g mask="url(#cut-brand-oracle)"><path vector-effect="non-scaling-stroke" d="M8 7.5L16 7.5A4.5 4.5 0 0 1 16 16.5L8 16.5A4.5 4.5 0 0 1 8 7.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
