import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled creative-commons core icon. */
const icon = {
    body: '<mask id="cut-creative-commons" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10.5 9.75A2.75 2.75 0 1 0 10.5 14.25" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M16.5 9.75A2.75 2.75 0 1 0 16.5 14.25" stroke="#000"/></mask><g mask="url(#cut-creative-commons)"><path vector-effect="non-scaling-stroke" d="M20.5 12A8.5 8.5 0 1 1 3.5 12A8.5 8.5 0 1 1 20.5 12Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
