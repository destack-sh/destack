import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled message-circle-question-mark core icon. */
const icon = {
    body: '<mask id="cut-message-circle-question-mark" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><g stroke="#000"><g transform="translate(12 10.75) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M8.5 8.5A3.5 3.5 0 1 1 13.4 11.7C12.55 12.1 12 12.95 12 13.9L12 14.75"/></g><path vector-effect="non-scaling-stroke" d="M13.1 14.32a1.1 1.1 0 1 1 -2.2 0a1.1 1.1 0 1 1 2.2 0Z" fill="#000" stroke="none"/></g></mask><g mask="url(#cut-message-circle-question-mark)"><path vector-effect="non-scaling-stroke" d="M12 4C16.75 4 20.5 7 20.5 10.75C20.5 14.5 16.75 17.5 12 17.5C11.15 17.5 10.3 17.4 9.5 17.2L4.75 20.5L6.1 16.5C4.4 15.1 3.5 13.1 3.5 10.75C3.5 7 7.25 4 12 4Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
