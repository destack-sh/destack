import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled circuit-board core icon. */
const icon = {
    body: '<mask id="cut-circuit-board" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M8 3.5L8 8L11 8" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M16 20.5L16 15L13 15" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M3.5 14L8 14L10 16" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M13.1 8A1.1 1.1 0 1 1 10.9 8A1.1 1.1 0 1 1 13.1 8L13.1 8ZM13.1 15A1.1 1.1 0 1 1 10.9 15A1.1 1.1 0 1 1 13.1 15L13.1 15ZM10.9 17.5A0.9 0.9 0 1 1 9.1 17.5A0.9 0.9 0 1 1 10.9 17.5Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-circuit-board)"><path vector-effect="non-scaling-stroke" d="M5 3.5L19 3.5A1.5 1.5 0 0 1 20.5 5L20.5 19A1.5 1.5 0 0 1 19 20.5L5 20.5A1.5 1.5 0 0 1 3.5 19L3.5 5A1.5 1.5 0 0 1 5 3.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
