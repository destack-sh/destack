import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled piano core icon. */
const icon = {
    body: '<mask id="cut-piano" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M7.25 12L7.25 19" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M12 12L12 19" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M16.75 12L16.75 19" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M6 5L8.5 5L8.5 12L6 12L6 5ZM10.75 5L13.25 5L13.25 12L10.75 12L10.75 5ZM15.5 5L18 5L18 12L15.5 12L15.5 5Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-piano)"><path vector-effect="non-scaling-stroke" d="M4 5L20 5A1.5 1.5 0 0 1 21.5 6.5L21.5 17.5A1.5 1.5 0 0 1 20 19L4 19A1.5 1.5 0 0 1 2.5 17.5L2.5 6.5A1.5 1.5 0 0 1 4 5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
