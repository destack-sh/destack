import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled guitar core icon. */
const icon = {
    body: '<mask id="cut-guitar" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10.41 16.36A1.25 1.25 45 1 1 8.64 14.59A1.25 1.25 45 1 1 10.41 16.36Z" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M6.52 16.71L8.29 18.48" stroke="#000"/></mask><g mask="url(#cut-guitar)"><path vector-effect="non-scaling-stroke" d="M9.19 11.95A3 3 45 1 1 13.05 15.81A4.25 4.25 45 1 1 9.19 11.95Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M14.12 10.88L18.01 6.99"/><path vector-effect="non-scaling-stroke" d="M18.89 4.69L20.31 6.11L18.72 7.7L17.3 6.28L18.89 4.69Z" fill="currentColor" stroke="none"/>',
} satisfies IconDrawing;

export default icon;
