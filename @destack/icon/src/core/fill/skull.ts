import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled skull core icon. */
const icon = {
    body: '<mask id="cut-skull" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M12 21.5L12 19.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M11 11A2 2 0 1 1 7 11A2 2 0 1 1 11 11Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M17 11A2 2 0 1 1 13 11A2 2 0 1 1 17 11Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-skull)"><path vector-effect="non-scaling-stroke" d="M8.5 21.5L8.5 18.5L6.5 18.5A2 2 0 0 1 4.5 16.5L4.5 10.5A7.5 7.5 0 0 1 19.5 10.5L19.5 16.5A2 2 0 0 1 17.5 18.5L15.5 18.5L15.5 21.5L8.5 21.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
