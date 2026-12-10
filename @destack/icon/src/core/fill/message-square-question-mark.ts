import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled message-square-question-mark core icon. */
const icon = {
    body: '<mask id="cut-message-square-question-mark" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><g stroke="#000"><g transform="translate(12 10.25) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M8.5 8.5A3.5 3.5 0 1 1 13.4 11.7C12.55 12.1 12 12.95 12 13.9L12 14.75"/></g><path vector-effect="non-scaling-stroke" d="M13.1 13.82a1.1 1.1 0 1 1 -2.2 0a1.1 1.1 0 1 1 2.2 0Z" fill="#000" stroke="none"/></g></mask><g mask="url(#cut-message-square-question-mark)"><path vector-effect="non-scaling-stroke" d="M4 3.5L20 3.5A1.5 1.5 0 0 1 21.5 5L21.5 15.5A1.5 1.5 0 0 1 20 17L8 17L3.5 21L3.5 5A1.5 1.5 0 0 1 4 3.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
