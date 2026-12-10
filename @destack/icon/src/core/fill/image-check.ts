import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled image-check core icon. */
const icon = {
    body: '<mask id="cut-image-check" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M22.75 17.75a5 5 0 1 1 -10 0a5 5 0 1 1 10 0Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-image-check)"><mask id="cut-image" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10.25 9A1.75 1.75 0 1 1 6.75 9A1.75 1.75 0 1 1 10.25 9Z" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M3.5 17L8.25 12.25L12.25 16.25L15 13.5L20.5 19" stroke="#000"/></mask><g mask="url(#cut-image)"><path vector-effect="non-scaling-stroke" d="M4.5 3.5L19.5 3.5A1.5 1.5 0 0 1 21 5L21 19A1.5 1.5 0 0 1 19.5 20.5L4.5 20.5A1.5 1.5 0 0 1 3 19L3 5A1.5 1.5 0 0 1 4.5 3.5Z" fill="currentColor"/></g></g><g transform="translate(17.75 17.75) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M5 12.5L9.5 17L19 7.5"/></g>',
} satisfies IconDrawing;

export default icon;
