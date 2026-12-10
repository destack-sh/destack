import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled owl core icon. */
const icon = {
    body: '<mask id="cut-owl" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M11.5 10.5A2.25 2.25 0 1 1 7 10.5A2.25 2.25 0 1 1 11.5 10.5Z" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M17 10.5A2.25 2.25 0 1 1 12.5 10.5A2.25 2.25 0 1 1 17 10.5Z" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M10.05 10.5A0.8 0.8 0 1 1 8.45 10.5A0.8 0.8 0 1 1 10.05 10.5Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M15.55 10.5A0.8 0.8 0 1 1 13.95 10.5A0.8 0.8 0 1 1 15.55 10.5Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M11.25 13.25L12 14.5L12.75 13.25" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M8.5 17.5C10.75 18.5 13.25 18.5 15.5 17.5" stroke="#000"/></mask><g mask="url(#cut-owl)"><path vector-effect="non-scaling-stroke" d="M5.5 9L5.5 3.5L9 6L15 6L18.5 3.5L18.5 9L18.5 15.5A6.5 6.5 0 0 1 5.5 15.5L5.5 9Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
