import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled panorama core icon. */
const icon = {
    body: '<mask id="cut-panorama" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M2.5 15.5L7.5 11L11 14L14 11.5L21.5 15.5" stroke="#000"/></mask><g mask="url(#cut-panorama)"><path vector-effect="non-scaling-stroke" d="M2.5 6C8.75 7.5 15.25 7.5 21.5 6L21.5 18C15.25 16.5 8.75 16.5 2.5 18L2.5 6Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
