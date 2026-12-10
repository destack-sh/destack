import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled save-pen core icon. */
const icon = {
    body: '<mask id="cut-save-pen" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M22.75 17.75a5 5 0 1 1 -10 0a5 5 0 1 1 10 0Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-save-pen)"><mask id="cut-save" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M7.5 3.5L7.5 8L15.5 8L15.5 3.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M7 20.5L7 14L17 14L17 20.5" stroke="#000"/></mask><g mask="url(#cut-save)"><path vector-effect="non-scaling-stroke" d="M5 3.5L16.5 3.5L20.5 7.5L20.5 19A1.5 1.5 0 0 1 19 20.5L5 20.5A1.5 1.5 0 0 1 3.5 19L3.5 5A1.5 1.5 0 0 1 5 3.5Z" fill="currentColor"/></g></g><g transform="translate(17.75 17.75) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M17 3.5A2.12 2.12 0 0 1 20 6.5L8.5 18L4 19.5L5.5 15L17 3.5Z"/></g>',
} satisfies IconDrawing;

export default icon;
