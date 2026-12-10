import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled pill core icon. */
const icon = {
    body: '<mask id="cut-pill" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M9.53 9.53L13.41 5.64A3.5 3.5 315 0 1 18.36 10.59L14.47 14.47L9.53 9.53Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-pill)"><path vector-effect="non-scaling-stroke" d="M5.64 13.41L13.41 5.64A3.5 3.5 315 0 1 18.36 5.64L18.36 5.64A3.5 3.5 315 0 1 18.36 10.59L10.59 18.36A3.5 3.5 315 0 1 5.64 18.36L5.64 18.36A3.5 3.5 315 0 1 5.64 13.41Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
