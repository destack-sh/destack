import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled teddy-bear core icon. */
const icon = {
    body: '<mask id="cut-teddy-bear" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M8.75 16.5A3.25 2.5 0 1 0 15.25 16.5A3.25 2.5 0 1 0 8.75 16.5Z" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M10.75 15.5A1.25 0.9 0 1 0 13.25 15.5A1.25 0.9 0 1 0 10.75 15.5Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10.25 12A1 1 0 1 1 8.25 12A1 1 0 1 1 10.25 12Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M15.75 12A1 1 0 1 1 13.75 12A1 1 0 1 1 15.75 12Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-teddy-bear)"><path vector-effect="non-scaling-stroke" d="M19.75 13.25A7.75 7.75 0 1 1 4.25 13.25A7.75 7.75 0 1 1 19.75 13.25Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M5.58 8.92A2.75 2.75 0 1 1 9 6.11"/><path vector-effect="non-scaling-stroke" d="M15 6.11A2.75 2.75 0 1 1 18.42 8.92"/>',
} satisfies IconDrawing;

export default icon;
