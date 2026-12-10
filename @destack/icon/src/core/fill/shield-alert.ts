import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled shield-alert core icon. */
const icon = {
    body: '<mask id="cut-shield-alert" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M12 8L12 12.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M13 15.75A1 1 0 1 1 11 15.75A1 1 0 1 1 13 15.75Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-shield-alert)"><path vector-effect="non-scaling-stroke" d="M12 3.25L5 6L5 11.5C5 15.75 8 19 12 20.5C16 19 19 15.75 19 11.5L19 6L12 3.25Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
