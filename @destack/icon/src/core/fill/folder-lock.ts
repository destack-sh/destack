import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled folder-lock core icon. */
const icon = {
    body: '<mask id="cut-folder-lock" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><g stroke="#000"><g transform="translate(12 13.25) scale(0.55) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M6 10.5L18 10.5A1.5 1.5 0 0 1 19.5 12L19.5 19.5A1.5 1.5 0 0 1 18 21L6 21A1.5 1.5 0 0 1 4.5 19.5L4.5 12A1.5 1.5 0 0 1 6 10.5Z"/><path vector-effect="non-scaling-stroke" d="M12 14.5L12 17.5"/><path vector-effect="non-scaling-stroke" d="M8 10.5L8 7.5A4 4 0 0 1 16 7.5L16 10.5"/></g></g></mask><g mask="url(#cut-folder-lock)"><path vector-effect="non-scaling-stroke" d="M2.5 6.5A1.5 1.5 0 0 1 4 5L9 5L11 7.5L20 7.5A1.5 1.5 0 0 1 21.5 9L21.5 18.5A1.5 1.5 0 0 1 20 20L4 20A1.5 1.5 0 0 1 2.5 18.5L2.5 6.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
