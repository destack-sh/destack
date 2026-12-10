import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled shopping-bag-check core icon. */
const icon = {
    body: '<mask id="cut-shopping-bag-check" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M22.75 17.75a5 5 0 1 1 -10 0a5 5 0 1 1 10 0Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-shopping-bag-check)"><path vector-effect="non-scaling-stroke" d="M4.5 7L19.5 7L18.5 21L5.5 21L4.5 7Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M8.5 9.5L8.5 6.5A3.5 3.5 0 0 1 15.5 6.5L15.5 9.5"/></g><g transform="translate(17.75 17.75) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M5 12.5L9.5 17L19 7.5"/></g>',
} satisfies IconDrawing;

export default icon;
