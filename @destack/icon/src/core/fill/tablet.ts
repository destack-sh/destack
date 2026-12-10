import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled tablet core icon. */
const icon = {
    body: '<mask id="cut-tablet" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M6.25 7L17.75 7A0.75 0.75 0 0 1 18.5 7.75L18.5 16.25A0.75 0.75 0 0 1 17.75 17L6.25 17A0.75 0.75 0 0 1 5.5 16.25L5.5 7.75A0.75 0.75 0 0 1 6.25 7Z" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M4.6 12A0.6 0.6 0 1 1 3.4 12A0.6 0.6 0 1 1 4.6 12Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-tablet)"><path vector-effect="non-scaling-stroke" d="M5 4.5L19 4.5A2.5 2.5 0 0 1 21.5 7L21.5 17A2.5 2.5 0 0 1 19 19.5L5 19.5A2.5 2.5 0 0 1 2.5 17L2.5 7A2.5 2.5 0 0 1 5 4.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
