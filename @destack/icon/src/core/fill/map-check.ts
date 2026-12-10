import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled map-check core icon. */
const icon = {
    body: '<mask id="cut-map-check" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M22.75 17.75a5 5 0 1 1 -10 0a5 5 0 1 1 10 0Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-map-check)"><mask id="cut-map" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M9 3.5L9 18" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M15 6L15 20.5" stroke="#000"/></mask><g mask="url(#cut-map)"><path vector-effect="non-scaling-stroke" d="M3 6L9 3.5L15 6L21 3.5L21 18L15 20.5L9 18L3 20.5L3 6Z" fill="currentColor"/></g></g><g transform="translate(17.75 17.75) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M5 12.5L9.5 17L19 7.5"/></g>',
} satisfies IconDrawing;

export default icon;
