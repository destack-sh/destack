import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled brand-deel core icon. */
const icon = {
    body: '<mask id="cut-brand-deel" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M13 7.5L13 16.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M13 13.75A2.75 2.75 0 1 1 7.5 13.75A2.75 2.75 0 1 1 13 13.75Z" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M16.5 16.5L16.5 16.51" stroke="#000"/></mask><g mask="url(#cut-brand-deel)"><path vector-effect="non-scaling-stroke" d="M3.5 6.5A3 3 0 0 1 6.5 3.5L17.5 3.5A3 3 0 0 1 20.5 6.5L20.5 17.5A3 3 0 0 1 17.5 20.5L6.5 20.5A3 3 0 0 1 3.5 17.5L3.5 6.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
