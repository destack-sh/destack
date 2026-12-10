import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled briefcase-check core icon. */
const icon = {
    body: '<mask id="cut-briefcase-check" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M22.75 17.75a5 5 0 1 1 -10 0a5 5 0 1 1 10 0Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-briefcase-check)"><mask id="cut-briefcase" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M2.5 12.5L21.5 12.5" stroke="#000"/></mask><g mask="url(#cut-briefcase)"><path vector-effect="non-scaling-stroke" d="M4 7L20 7A1.5 1.5 0 0 1 21.5 8.5L21.5 18.5A1.5 1.5 0 0 1 20 20L4 20A1.5 1.5 0 0 1 2.5 18.5L2.5 8.5A1.5 1.5 0 0 1 4 7Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M8.5 7L8.5 5A1.5 1.5 0 0 1 10 3.5L14 3.5A1.5 1.5 0 0 1 15.5 5L15.5 7"/></g><g transform="translate(17.75 17.75) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M5 12.5L9.5 17L19 7.5"/></g>',
} satisfies IconDrawing;

export default icon;
