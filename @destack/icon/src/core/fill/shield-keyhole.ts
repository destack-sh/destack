import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled shield-keyhole core icon. */
const icon = {
    body: '<mask id="cut-shield-keyhole" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M13.75 10A1.75 1.75 0 1 1 10.25 10A1.75 1.75 0 1 1 13.75 10Z" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M12 11.75L12 15" stroke="#000"/></mask><g mask="url(#cut-shield-keyhole)"><path vector-effect="non-scaling-stroke" d="M12 3.25L5 6L5 11.5C5 15.75 8 19 12 20.5C16 19 19 15.75 19 11.5L19 6L12 3.25Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
