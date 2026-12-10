import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled lighthouse core icon. */
const icon = {
    body: '<mask id="cut-lighthouse" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M9.25 15.5L14.75 15.5" stroke="#000"/></mask><g mask="url(#cut-lighthouse)"><path vector-effect="non-scaling-stroke" d="M8.5 20.5L10 10.5L14 10.5L15.5 20.5L8.5 20.5Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M10 10.5L10 7.5L14 7.5L14 10.5L10 10.5Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M9.5 7.5L12 5L14.5 7.5L9.5 7.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M6 20.5L18 20.5M8.5 10.5L15.5 10.5"/><path vector-effect="non-scaling-stroke" d="M7 7.5L3.5 6M7 10L3.5 11.5M17 7.5L20.5 6M17 10L20.5 11.5"/>',
} satisfies IconDrawing;

export default icon;
