import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled square-dot core icon. */
const icon = {
    body: '<mask id="cut-square-dot" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M13.25 12A1.25 1.25 0 1 1 10.75 12A1.25 1.25 0 1 1 13.25 12Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-square-dot)"><path vector-effect="non-scaling-stroke" d="M5 3.5L19 3.5A1.5 1.5 0 0 1 20.5 5L20.5 19A1.5 1.5 0 0 1 19 20.5L5 20.5A1.5 1.5 0 0 1 3.5 19L3.5 5A1.5 1.5 0 0 1 5 3.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
