import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled lock-keyhole-open core icon. */
const icon = {
    body: '<mask id="cut-lock-keyhole-open" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M13.5 14.75A1.5 1.5 0 1 1 10.5 14.75A1.5 1.5 0 1 1 13.5 14.75Z" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M12 16.25L12 18.25" stroke="#000"/></mask><g mask="url(#cut-lock-keyhole-open)"><path vector-effect="non-scaling-stroke" d="M6 10.5L18 10.5A1.5 1.5 0 0 1 19.5 12L19.5 19.5A1.5 1.5 0 0 1 18 21L6 21A1.5 1.5 0 0 1 4.5 19.5L4.5 12A1.5 1.5 0 0 1 6 10.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M8 10.5L8 7.5A4 4 0 0 1 15.75 6.1"/>',
} satisfies IconDrawing;

export default icon;
