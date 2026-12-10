import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled videotape core icon. */
const icon = {
    body: '<mask id="cut-videotape" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M2.5 9L21.5 9" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M10 14A2 2 0 1 1 6 14A2 2 0 1 1 10 14Z" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M18 14A2 2 0 1 1 14 14A2 2 0 1 1 18 14Z" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M10 14L14 14" stroke="#000"/></mask><g mask="url(#cut-videotape)"><path vector-effect="non-scaling-stroke" d="M4 5L20 5A1.5 1.5 0 0 1 21.5 6.5L21.5 17.5A1.5 1.5 0 0 1 20 19L4 19A1.5 1.5 0 0 1 2.5 17.5L2.5 6.5A1.5 1.5 0 0 1 4 5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
