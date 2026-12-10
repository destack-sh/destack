import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled tablets core icon. */
const icon = {
    body: '<mask id="cut-tablets" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M5.1 13.4L12.9 5.6" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M13.7 19.3L19.3 13.7" stroke="#000"/></mask><g mask="url(#cut-tablets)"><path vector-effect="non-scaling-stroke" d="M14.5 9.5A5.5 5.5 0 1 1 3.5 9.5A5.5 5.5 0 1 1 14.5 9.5Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M20.5 16.5A4 4 0 1 1 12.5 16.5A4 4 0 1 1 20.5 16.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
