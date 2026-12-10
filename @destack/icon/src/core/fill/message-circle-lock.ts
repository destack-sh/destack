import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled message-circle-lock core icon. */
const icon = {
    body: '<mask id="cut-message-circle-lock" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><g stroke="#000"><g transform="translate(12 10.75) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M6 10.5L18 10.5A1.5 1.5 0 0 1 19.5 12L19.5 19.5A1.5 1.5 0 0 1 18 21L6 21A1.5 1.5 0 0 1 4.5 19.5L4.5 12A1.5 1.5 0 0 1 6 10.5Z"/><path vector-effect="non-scaling-stroke" d="M12 14.5L12 17.5"/><path vector-effect="non-scaling-stroke" d="M8 10.5L8 7.5A4 4 0 0 1 16 7.5L16 10.5"/></g></g></mask><g mask="url(#cut-message-circle-lock)"><path vector-effect="non-scaling-stroke" d="M12 4C16.75 4 20.5 7 20.5 10.75C20.5 14.5 16.75 17.5 12 17.5C11.15 17.5 10.3 17.4 9.5 17.2L4.75 20.5L6.1 16.5C4.4 15.1 3.5 13.1 3.5 10.75C3.5 7 7.25 4 12 4Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
