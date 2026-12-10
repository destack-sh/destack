import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled monkey core icon. */
const icon = {
    body: '<mask id="cut-monkey" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M12 10.5C11 8.75 7.5 9 7.5 11.75C7.5 13 8.25 13.5 8.25 14.75C8.25 17 10 18.25 12 18.25C14 18.25 15.75 17 15.75 14.75C15.75 13.5 16.5 13 16.5 11.75C16.5 9 13 8.75 12 10.5Z" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M10.6 12.5A0.7 0.7 0 1 1 9.2 12.5A0.7 0.7 0 1 1 10.6 12.5ZM14.8 12.5A0.7 0.7 0 1 1 13.4 12.5A0.7 0.7 0 1 1 14.8 12.5Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10.75 16L13.25 16" stroke="#000"/></mask><g mask="url(#cut-monkey)"><path vector-effect="non-scaling-stroke" d="M18.5 12A6.5 6.5 0 1 1 5.5 12A6.5 6.5 0 1 1 18.5 12Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M5.75 10.75A2.1 2.1 0 1 0 5.75 14.25M18.25 10.75A2.1 2.1 0 1 1 18.25 14.25" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
