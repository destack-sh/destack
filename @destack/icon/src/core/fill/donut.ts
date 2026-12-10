import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled donut core icon. */
const icon = {
    body: '<mask id="cut-donut" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M15 12A3 3 0 1 1 9 12A3 3 0 1 1 15 12Z" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M7.5 7L8.75 7.75" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M15.75 6.5L15 7.75" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M17.75 11.25L19 11.75" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M15.75 16.75L15.25 18" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M8.25 17.25L9.5 16.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M5 11.75L6.25 12" stroke="#000"/></mask><g mask="url(#cut-donut)"><path vector-effect="non-scaling-stroke" d="M21.5 12A9.5 9.5 0 1 1 2.5 12A9.5 9.5 0 1 1 21.5 12Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
