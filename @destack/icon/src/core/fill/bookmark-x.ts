import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled bookmark-x core icon. */
const icon = {
    body: '<mask id="cut-bookmark-x" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M22.75 17.75a5 5 0 1 1 -10 0a5 5 0 1 1 10 0Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-bookmark-x)"><path vector-effect="non-scaling-stroke" d="M7 3.5L17 3.5L17 20.5L12 16.5L7 20.5L7 3.5Z" fill="currentColor"/></g><g transform="translate(17.75 17.75) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M7 7L17 17M17 7L7 17"/></g>',
} satisfies IconDrawing;

export default icon;
