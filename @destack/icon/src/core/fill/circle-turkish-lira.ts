import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled circle-turkish-lira core icon. */
const icon = {
    body: '<mask id="cut-circle-turkish-lira" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><g stroke="#000"><g transform="translate(12 12) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M9.5 3.5L9.5 20C14.25 20 18 16.5 18 12M5.5 11.5L13.5 8.5M5.5 15.5L13.5 12.5"/></g></g></mask><g mask="url(#cut-circle-turkish-lira)"><path vector-effect="non-scaling-stroke" d="M20.5 12A8.5 8.5 0 1 1 3.5 12A8.5 8.5 0 1 1 20.5 12Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
