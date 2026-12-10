import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled battery-full core icon. */
const icon = {
    body: '<mask id="cut-battery-full" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M5 9.5L7.75 9.5L7.75 14.5L5 14.5L5 9.5Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M9.62 9.5L12.37 9.5L12.37 14.5L9.62 14.5L9.62 9.5Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M14.25 9.5L17 9.5L17 14.5L14.25 14.5L14.25 9.5Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-battery-full)"><path vector-effect="non-scaling-stroke" d="M4 7L18 7A1.5 1.5 0 0 1 19.5 8.5L19.5 15.5A1.5 1.5 0 0 1 18 17L4 17A1.5 1.5 0 0 1 2.5 15.5L2.5 8.5A1.5 1.5 0 0 1 4 7Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M22 10.5L22 13.5"/>',
} satisfies IconDrawing;

export default icon;
