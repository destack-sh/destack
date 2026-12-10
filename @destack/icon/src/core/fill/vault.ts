import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled vault core icon. */
const icon = {
    body: '<mask id="cut-vault" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M16.5 11A3.5 3.5 0 1 1 9.5 11A3.5 3.5 0 1 1 16.5 11ZM10.5 8L15.5 14M15.5 8L10.5 14M3 7.5L5 7.5M3 14.5L5 14.5" stroke="#000"/></mask><g mask="url(#cut-vault)"><path vector-effect="non-scaling-stroke" d="M4.5 3.5L19.5 3.5A1.5 1.5 0 0 1 21 5L21 17A1.5 1.5 0 0 1 19.5 18.5L4.5 18.5A1.5 1.5 0 0 1 3 17L3 5A1.5 1.5 0 0 1 4.5 3.5Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M6 18.5L6 21M18 18.5L18 21"/>',
} satisfies IconDrawing;

export default icon;
