import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled target-arrow core icon. */
const icon = {
    body: '<mask id="cut-target-arrow" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M15 13.5A4.5 4.5 0 1 1 6 13.5A4.5 4.5 0 1 1 15 13.5Z" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M11.75 13.5A1.25 1.25 0 1 1 9.25 13.5A1.25 1.25 0 1 1 11.75 13.5Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10.5 13.5L18 6" stroke="#000"/></mask><g mask="url(#cut-target-arrow)"><path vector-effect="non-scaling-stroke" d="M18.5 13.5A8 8 0 1 1 2.5 13.5A8 8 0 1 1 18.5 13.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M18 6L18 2.5"/><path vector-effect="non-scaling-stroke" d="M18 6L21.5 6"/><path vector-effect="non-scaling-stroke" d="M16 4.5L16 2.5"/><path vector-effect="non-scaling-stroke" d="M19.5 8L21.5 8"/>',
} satisfies IconDrawing;

export default icon;
