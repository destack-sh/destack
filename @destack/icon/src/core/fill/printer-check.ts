import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled printer-check core icon. */
const icon = {
    body: '<mask id="cut-printer-check" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M22.75 17.75a5 5 0 1 1 -10 0a5 5 0 1 1 10 0Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-printer-check)"><mask id="cut-printer" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M6.5 14L17.5 14L17.5 20.5L6.5 20.5L6.5 14Z" stroke="#000"/></mask><g mask="url(#cut-printer)"><path vector-effect="non-scaling-stroke" d="M6.5 17.5L4 17.5A1.5 1.5 0 0 1 2.5 16L2.5 10.5A1.5 1.5 0 0 1 4 9L20 9A1.5 1.5 0 0 1 21.5 10.5L21.5 16A1.5 1.5 0 0 1 20 17.5L17.5 17.5" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M6.5 9L6.5 3.5L17.5 3.5L17.5 9"/></g><g transform="translate(17.75 17.75) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M5 12.5L9.5 17L19 7.5"/></g>',
} satisfies IconDrawing;

export default icon;
