import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled battery-plus core icon. */
const icon = {
    body: '<mask id="cut-battery-plus" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><g stroke="#000"><g transform="translate(11 12) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M12 5L12 19M5 12L19 12"/></g></g></mask><g mask="url(#cut-battery-plus)"><path vector-effect="non-scaling-stroke" d="M4 7L18 7A1.5 1.5 0 0 1 19.5 8.5L19.5 15.5A1.5 1.5 0 0 1 18 17L4 17A1.5 1.5 0 0 1 2.5 15.5L2.5 8.5A1.5 1.5 0 0 1 4 7Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M22 10.5L22 13.5"/></g>',
} satisfies IconDrawing;

export default icon;
