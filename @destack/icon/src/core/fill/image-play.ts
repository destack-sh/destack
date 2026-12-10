import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled image-play core icon. */
const icon = {
    body: '<mask id="cut-image-play" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10 9L10 15L14.8 12L10 9Z" stroke="#000"/></mask><g mask="url(#cut-image-play)"><path vector-effect="non-scaling-stroke" d="M4.5 3.5L19.5 3.5A1.5 1.5 0 0 1 21 5L21 19A1.5 1.5 0 0 1 19.5 20.5L4.5 20.5A1.5 1.5 0 0 1 3 19L3 5A1.5 1.5 0 0 1 4.5 3.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
