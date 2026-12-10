import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled gavel core icon. */
const icon = {
    body: '<mask id="cut-gavel" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M15.61 4.39L12 7.99M18.61 7.39L15.01 11" stroke="#000"/></mask><g mask="url(#cut-gavel)"><path vector-effect="non-scaling-stroke" d="M14.4 3.19L19.81 8.6A0.85 0.85 45 0 1 19.81 9.8L17.41 12.2A0.85 0.85 45 0 1 16.21 12.2L10.8 6.79A0.85 0.85 45 0 1 10.8 5.59L13.2 3.19A0.85 0.85 45 0 1 14.4 3.19Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M13.5 9.5L6.89 16.11"/><path vector-effect="non-scaling-stroke" d="M13 20.5L21 20.5"/>',
} satisfies IconDrawing;

export default icon;
