import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled file-chart-pie core icon. */
const icon = {
    body: '<mask id="cut-file-chart-pie" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><g stroke="#000"><g transform="translate(12 14) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M20.5 12A8.5 8.5 0 1 1 3.5 12A8.5 8.5 0 1 1 20.5 12Z"/><path vector-effect="non-scaling-stroke" d="M12 3.5L12 12L20.5 12"/></g></g></mask><g mask="url(#cut-file-chart-pie)"><mask id="cut-file" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M14 2.5L14 7L18.5 7" stroke="#000"/></mask><g mask="url(#cut-file)"><path vector-effect="non-scaling-stroke" d="M5.5 2.5L14 2.5L18.5 7L18.5 21.5L5.5 21.5L5.5 2.5Z" fill="currentColor"/></g></g>',
} satisfies IconDrawing;

export default icon;
