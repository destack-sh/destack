import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled whistle core icon. */
const icon = {
    body: '<mask id="cut-whistle" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10 14A1.5 1.5 0 1 1 7 14A1.5 1.5 0 1 1 10 14Z" stroke="#000"/></mask><g mask="url(#cut-whistle)"><path vector-effect="non-scaling-stroke" d="M8.5 8.5L21 8.5L21 12.5L13.79 12.5A5.5 5.5 0 1 1 8.5 8.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
