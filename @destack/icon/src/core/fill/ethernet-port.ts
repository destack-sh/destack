import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled ethernet-port core icon. */
const icon = {
    body: '<mask id="cut-ethernet-port" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M7 17L7 14" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M10 17L10 14" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M14 17L14 14" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M17 17L17 14" stroke="#000"/></mask><g mask="url(#cut-ethernet-port)"><path vector-effect="non-scaling-stroke" d="M4.5 7L19.5 7A1.5 1.5 0 0 1 21 8.5L21 15.5A1.5 1.5 0 0 1 19.5 17L4.5 17A1.5 1.5 0 0 1 3 15.5L3 8.5A1.5 1.5 0 0 1 4.5 7Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M9 7L9 5L15 5L15 7"/>',
} satisfies IconDrawing;

export default icon;
