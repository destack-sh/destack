import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled bell-check core icon. */
const icon = {
    body: '<mask id="cut-bell-check" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M22.75 17.75a5 5 0 1 1 -10 0a5 5 0 1 1 10 0Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-bell-check)"><path vector-effect="non-scaling-stroke" d="M4 17.5C5.5 16 6 14.25 6 10A6 6 0 0 1 18 10C18 14.25 18.5 16 20 17.5L4 17.5Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M10 20A2 2 0 0 0 14 20"/></g><g transform="translate(17.75 17.75) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M5 12.5L9.5 17L19 7.5"/></g>',
} satisfies IconDrawing;

export default icon;
