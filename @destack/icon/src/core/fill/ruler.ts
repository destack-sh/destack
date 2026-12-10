import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled ruler core icon. */
const icon = {
    body: '<mask id="cut-ruler" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M6 13L7.75 14.75" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M9 10L11.5 12.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M12 7L13.75 8.75" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M15 4L16.75 5.75" stroke="#000"/></mask><g mask="url(#cut-ruler)"><path vector-effect="non-scaling-stroke" d="M2.5 16.5L16.5 2.5L21.5 7.5L7.5 21.5L2.5 16.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
