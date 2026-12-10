import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled message-circle-warning core icon. */
const icon = {
    body: '<mask id="cut-message-circle-warning" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M12 7.5L12 11" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M12.9 13.75A0.9 0.9 0 1 1 11.1 13.75A0.9 0.9 0 1 1 12.9 13.75Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-message-circle-warning)"><path vector-effect="non-scaling-stroke" d="M12 4C16.75 4 20.5 7 20.5 10.75C20.5 14.5 16.75 17.5 12 17.5C11.15 17.5 10.3 17.4 9.5 17.2L4.75 20.5L6.1 16.5C4.4 15.1 3.5 13.1 3.5 10.75C3.5 7 7.25 4 12 4Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
