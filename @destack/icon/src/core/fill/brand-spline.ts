import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled brand-spline core icon. */
const icon = {
    body: '<mask id="cut-brand-spline" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M8 10A4.5 4.5 0 0 1 12 7" stroke="#000"/></mask><g mask="url(#cut-brand-spline)"><path vector-effect="non-scaling-stroke" d="M20.5 12A8.5 8.5 0 1 1 3.5 12A8.5 8.5 0 1 1 20.5 12Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
