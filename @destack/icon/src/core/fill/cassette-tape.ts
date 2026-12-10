import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled cassette-tape core icon. */
const icon = {
    body: '<mask id="cut-cassette-tape" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10 11A2 2 0 1 1 6 11A2 2 0 1 1 10 11Z" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M18 11A2 2 0 1 1 14 11A2 2 0 1 1 18 11Z" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M10 11L14 11" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M6 19L8 15L16 15L18 19" stroke="#000"/></mask><g mask="url(#cut-cassette-tape)"><path vector-effect="non-scaling-stroke" d="M4 5L20 5A1.5 1.5 0 0 1 21.5 6.5L21.5 17.5A1.5 1.5 0 0 1 20 19L4 19A1.5 1.5 0 0 1 2.5 17.5L2.5 6.5A1.5 1.5 0 0 1 4 5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
