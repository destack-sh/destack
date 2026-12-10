import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled funnel-x core icon. */
const icon = {
    body: '<mask id="cut-funnel-x" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M22.75 17.75a5 5 0 1 1 -10 0a5 5 0 1 1 10 0Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-funnel-x)"><path vector-effect="non-scaling-stroke" d="M3.5 4.5L20.5 4.5L14 12.5L14 19.5L10 21L10 12.5L3.5 4.5Z" fill="currentColor"/></g><g transform="translate(17.75 17.75) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M7 7L17 17M17 7L7 17"/></g>',
} satisfies IconDrawing;

export default icon;
