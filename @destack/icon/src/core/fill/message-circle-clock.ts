import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled message-circle-clock core icon. */
const icon = {
    body: '<mask id="cut-message-circle-clock" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><g stroke="#000"><g transform="translate(12 10.75) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M20.5 12A8.5 8.5 0 1 1 3.5 12A8.5 8.5 0 1 1 20.5 12Z"/><path vector-effect="non-scaling-stroke" d="M12 6.75L12 12L15.25 13.88"/><path vector-effect="non-scaling-stroke" d="M12.6 4.85A0.6 0.6 0 1 1 11.4 4.85A0.6 0.6 0 1 1 12.6 4.85ZM12.6 19.15A0.6 0.6 0 1 1 11.4 19.15A0.6 0.6 0 1 1 12.6 19.15ZM19.75 12A0.6 0.6 0 1 1 18.55 12A0.6 0.6 0 1 1 19.75 12ZM5.45 12A0.6 0.6 0 1 1 4.25 12A0.6 0.6 0 1 1 5.45 12Z" fill="#000" stroke="none"/></g></g></mask><g mask="url(#cut-message-circle-clock)"><path vector-effect="non-scaling-stroke" d="M12 4C16.75 4 20.5 7 20.5 10.75C20.5 14.5 16.75 17.5 12 17.5C11.15 17.5 10.3 17.4 9.5 17.2L4.75 20.5L6.1 16.5C4.4 15.1 3.5 13.1 3.5 10.75C3.5 7 7.25 4 12 4Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
