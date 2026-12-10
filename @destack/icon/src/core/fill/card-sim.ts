import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled card-sim core icon. */
const icon = {
    body: '<mask id="cut-card-sim" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M9 10.5L15 10.5A1 1 0 0 1 16 11.5L16 17A1 1 0 0 1 15 18L9 18A1 1 0 0 1 8 17L8 11.5A1 1 0 0 1 9 10.5Z" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M12 10.5L12 18" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M8 14.25L16 14.25" stroke="#000"/></mask><g mask="url(#cut-card-sim)"><path vector-effect="non-scaling-stroke" d="M6.5 2.5L15 2.5L19 6.5L19 20A1.5 1.5 0 0 1 17.5 21.5L6.5 21.5A1.5 1.5 0 0 1 5 20L5 4A1.5 1.5 0 0 1 6.5 2.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
