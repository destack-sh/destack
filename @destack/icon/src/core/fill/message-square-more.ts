import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled message-square-more core icon. */
const icon = {
    body: '<mask id="cut-message-square-more" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><g stroke="#000"><g transform="translate(12 10.25) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M7.85 12A1.85 1.85 0 1 1 4.15 12A1.85 1.85 0 1 1 7.85 12ZM13.85 12A1.85 1.85 0 1 1 10.15 12A1.85 1.85 0 1 1 13.85 12L13.85 12ZM19.85 12A1.85 1.85 0 1 1 16.15 12A1.85 1.85 0 1 1 19.85 12Z" fill="#000" stroke="none"/></g></g></mask><g mask="url(#cut-message-square-more)"><path vector-effect="non-scaling-stroke" d="M4 3.5L20 3.5A1.5 1.5 0 0 1 21.5 5L21.5 15.5A1.5 1.5 0 0 1 20 17L8 17L3.5 21L3.5 5A1.5 1.5 0 0 1 4 3.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
