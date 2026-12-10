import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled ticket-percent core icon. */
const icon = {
    body: '<mask id="cut-ticket-percent" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M22.75 17.75a5 5 0 1 1 -10 0a5 5 0 1 1 10 0Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-ticket-percent)"><mask id="cut-ticket" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M15 6.5L15 8" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M15 11.25L15 12.75" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M15 16L15 17.5" stroke="#000"/></mask><g mask="url(#cut-ticket)"><path vector-effect="non-scaling-stroke" d="M2.5 9L2.5 6A1.5 1.5 0 0 1 4 4.5L20 4.5A1.5 1.5 0 0 1 21.5 6L21.5 9A3 3 0 0 0 21.5 15L21.5 18A1.5 1.5 0 0 1 20 19.5L4 19.5A1.5 1.5 0 0 1 2.5 18L2.5 15A3 3 0 0 0 2.5 9Z" fill="currentColor"/></g></g><g transform="translate(17.75 17.75) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M19 5L5 19M9.25 7A2.25 2.25 0 1 1 4.75 7A2.25 2.25 0 1 1 9.25 7ZM19.25 17A2.25 2.25 0 1 1 14.75 17A2.25 2.25 0 1 1 19.25 17Z"/></g>',
} satisfies IconDrawing;

export default icon;
