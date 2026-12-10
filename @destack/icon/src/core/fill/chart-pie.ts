import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled chart-pie core icon. */
const icon = {
    body: '<mask id="cut-chart-pie" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M12 3.5L12 12L20.5 12" stroke="#000"/></mask><g mask="url(#cut-chart-pie)"><path vector-effect="non-scaling-stroke" d="M20.5 12A8.5 8.5 0 1 1 3.5 12A8.5 8.5 0 1 1 20.5 12Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
