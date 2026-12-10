import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled message-square-diff core icon. */
const icon = {
    body: '<mask id="cut-message-square-diff" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><g stroke="#000"><g transform="translate(12 10.25) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M12 3.5L12 12.5M7.5 8L16.5 8M7.5 18L16.5 18"/></g></g></mask><g mask="url(#cut-message-square-diff)"><path vector-effect="non-scaling-stroke" d="M4 3.5L20 3.5A1.5 1.5 0 0 1 21.5 5L21.5 15.5A1.5 1.5 0 0 1 20 17L8 17L3.5 21L3.5 5A1.5 1.5 0 0 1 4 3.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
