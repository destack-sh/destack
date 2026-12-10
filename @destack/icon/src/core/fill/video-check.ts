import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled video-check core icon. */
const icon = {
    body: '<mask id="cut-video-check" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M22.75 17.75a5 5 0 1 1 -10 0a5 5 0 1 1 10 0Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-video-check)"><path vector-effect="non-scaling-stroke" d="M4 6L14 6A1.5 1.5 0 0 1 15.5 7.5L15.5 16.5A1.5 1.5 0 0 1 14 18L4 18A1.5 1.5 0 0 1 2.5 16.5L2.5 7.5A1.5 1.5 0 0 1 4 6Z" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M15.5 10.5L21.5 7L21.5 17L15.5 13.5"/></g><g transform="translate(17.75 17.75) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M5 12.5L9.5 17L19 7.5"/></g>',
} satisfies IconDrawing;

export default icon;
