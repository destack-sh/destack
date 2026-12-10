import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled target core icon. */
const icon = {
    body: '<mask id="cut-target" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M17 12A5 5 0 1 1 7 12A5 5 0 1 1 17 12Z" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M13.5 12A1.5 1.5 0 1 1 10.5 12A1.5 1.5 0 1 1 13.5 12Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-target)"><path vector-effect="non-scaling-stroke" d="M20.5 12A8.5 8.5 0 1 1 3.5 12A8.5 8.5 0 1 1 20.5 12Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
