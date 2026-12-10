import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled bug-play core icon. */
const icon = {
    body: '<mask id="cut-bug-play" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M22.75 17.75a5 5 0 1 1 -10 0a5 5 0 1 1 10 0Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-bug-play)"><path vector-effect="non-scaling-stroke" d="M12 8L12 8A5 5 0 0 1 17 13L17 16A5 5 0 0 1 12 21L12 21A5 5 0 0 1 7 16L7 13A5 5 0 0 1 12 8Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M12 13L12 21M9 8L9 6.5A3 3 0 0 1 15 6.5L15 8M7 13L3 13M21 13L17 13M3.5 8L7 10.5M20.5 8L17 10.5M3.5 19.5L7.5 17M20.5 19.5L16.5 17"/></g><g transform="translate(17.75 17.75) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M6.75 4.75L6.75 19.25L18.35 12L6.75 4.75Z"/></g>',
} satisfies IconDrawing;

export default icon;
