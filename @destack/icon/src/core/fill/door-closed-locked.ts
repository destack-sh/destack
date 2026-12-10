import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled door-closed-locked core icon. */
const icon = {
    body: '<mask id="cut-door-closed-locked" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M22.75 17.75a5 5 0 1 1 -10 0a5 5 0 1 1 10 0Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-door-closed-locked)"><mask id="cut-door-closed" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M15.75 12.5A1 1 0 1 1 13.75 12.5A1 1 0 1 1 15.75 12.5Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-door-closed)"><path vector-effect="non-scaling-stroke" d="M6 20.5L6 5A1.5 1.5 0 0 1 7.5 3.5L16.5 3.5A1.5 1.5 0 0 1 18 5L18 20.5L6 20.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M3 20.5L21 20.5"/></g><g transform="translate(17.75 17.75) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M6 10.5L18 10.5A1.5 1.5 0 0 1 19.5 12L19.5 19.5A1.5 1.5 0 0 1 18 21L6 21A1.5 1.5 0 0 1 4.5 19.5L4.5 12A1.5 1.5 0 0 1 6 10.5Z"/><path vector-effect="non-scaling-stroke" d="M12 14.5L12 17.5"/><path vector-effect="non-scaling-stroke" d="M8 10.5L8 7.5A4 4 0 0 1 16 7.5L16 10.5"/></g>',
} satisfies IconDrawing;

export default icon;
