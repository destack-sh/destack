import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled mic-audio-lines core icon. */
const icon = {
    body: '<mask id="cut-mic-audio-lines" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M22.75 17.75a5 5 0 1 1 -10 0a5 5 0 1 1 10 0Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-mic-audio-lines)"><path vector-effect="non-scaling-stroke" d="M9 6.5A3 3 0 0 1 15 6.5L15 12A3 3 0 0 1 9 12L9 6.5Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M5.5 11.5A6.5 6.5 0 0 0 18.5 11.5M12 18L12 21.5M8.5 21.5L15.5 21.5"/></g><g transform="translate(17.75 17.75) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M3.5 10L3.5 14M7.5 6L7.5 18M11.5 3.5L11.5 20.5M15.5 8L15.5 16M19.5 10.5L19.5 13.5"/></g>',
} satisfies IconDrawing;

export default icon;
