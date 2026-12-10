import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled face-upside-down core icon. */
const icon = {
    body: '<mask id="cut-face-upside-down" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M14 14.25A1 1 180 1 1 16 14.25A1 1 180 1 1 14 14.25Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M8 14.25A1 1 180 1 1 10 14.25A1 1 180 1 1 8 14.25Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M15 9.5C14.25 8.75 13.25 8.25 12 8.25C10.75 8.25 9.75 8.75 9 9.5" stroke="#000"/></mask><g mask="url(#cut-face-upside-down)"><path vector-effect="non-scaling-stroke" d="M3.5 12A8.5 8.5 180 1 1 20.5 12A8.5 8.5 180 1 1 3.5 12Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
