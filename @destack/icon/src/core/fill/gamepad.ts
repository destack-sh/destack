import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled gamepad core icon. */
const icon = {
    body: '<mask id="cut-gamepad" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M6 10.5L10 10.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M8 8.5L8 12.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M16 11.5A1 1 0 1 1 14 11.5A1 1 0 1 1 16 11.5ZM18.25 9.25A1 1 0 1 1 16.25 9.25A1 1 0 1 1 18.25 9.25Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-gamepad)"><path vector-effect="non-scaling-stroke" d="M7.5 6L16.5 6A4.5 4.5 0 0 1 21 10.5L21 15.25A2.75 2.75 0 0 1 16.1 16.95L14.5 15L9.5 15L7.9 16.95A2.75 2.75 0 0 1 3 15.25L3 10.5A4.5 4.5 0 0 1 7.5 6Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
