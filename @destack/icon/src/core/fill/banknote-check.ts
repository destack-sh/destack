import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled banknote-check core icon. */
const icon = {
    body: '<mask id="cut-banknote-check" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M22.75 17.75a5 5 0 1 1 -10 0a5 5 0 1 1 10 0Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-banknote-check)"><mask id="cut-banknote" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M14.5 12A2.5 2.5 0 1 1 9.5 12A2.5 2.5 0 1 1 14.5 12Z" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M6.9 12A0.9 0.9 0 1 1 5.1 12A0.9 0.9 0 1 1 6.9 12ZM18.9 12A0.9 0.9 0 1 1 17.1 12A0.9 0.9 0 1 1 18.9 12Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-banknote)"><path vector-effect="non-scaling-stroke" d="M4 6L20 6A1.5 1.5 0 0 1 21.5 7.5L21.5 16.5A1.5 1.5 0 0 1 20 18L4 18A1.5 1.5 0 0 1 2.5 16.5L2.5 7.5A1.5 1.5 0 0 1 4 6Z" fill="currentColor"/></g></g><g transform="translate(17.75 17.75) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M5 12.5L9.5 17L19 7.5"/></g>',
} satisfies IconDrawing;

export default icon;
