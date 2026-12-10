import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled clipboard-list core icon. */
const icon = {
    body: '<mask id="cut-clipboard-list" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><g stroke="#000"><g transform="translate(12 14) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M9 6L20 6M9 12L20 12M9 18L20 18"/><path vector-effect="non-scaling-stroke" d="M6.35 6A1.35 1.35 0 1 1 3.65 6A1.35 1.35 0 1 1 6.35 6ZM6.35 12A1.35 1.35 0 1 1 3.65 12A1.35 1.35 0 1 1 6.35 12ZM6.35 18A1.35 1.35 0 1 1 3.65 18A1.35 1.35 0 1 1 6.35 18Z" fill="#000" stroke="none"/></g></g></mask><g mask="url(#cut-clipboard-list)"><path vector-effect="non-scaling-stroke" d="M8.5 4.5L6 4.5A1.5 1.5 0 0 0 4.5 6L4.5 20A1.5 1.5 0 0 0 6 21.5L18 21.5A1.5 1.5 0 0 0 19.5 20L19.5 6A1.5 1.5 0 0 0 18 4.5L15.5 4.5" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M9.5 2.5L14.5 2.5A1 1 0 0 1 15.5 3.5L15.5 5.5A1 1 0 0 1 14.5 6.5L9.5 6.5A1 1 0 0 1 8.5 5.5L8.5 3.5A1 1 0 0 1 9.5 2.5Z"/></g>',
} satisfies IconDrawing;

export default icon;
