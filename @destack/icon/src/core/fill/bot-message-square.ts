import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled bot-message-square core icon. */
const icon = {
    body: '<mask id="cut-bot-message-square" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M9 8.5L9 11" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M15 8.5L15 11" stroke="#000"/></mask><g mask="url(#cut-bot-message-square)"><path vector-effect="non-scaling-stroke" d="M4 3.5L20 3.5A1.5 1.5 0 0 1 21.5 5L21.5 15.5A1.5 1.5 0 0 1 20 17L8 17L3.5 21L3.5 5A1.5 1.5 0 0 1 4 3.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
