import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled construction core icon. */
const icon = {
    body: '<mask id="cut-construction" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M8.5 6L5.5 12M13.5 6L10.5 12M18.5 6L15.5 12" stroke="#000"/></mask><g mask="url(#cut-construction)"><path vector-effect="non-scaling-stroke" d="M4 6L20 6A1 1 0 0 1 21 7L21 11A1 1 0 0 1 20 12L4 12A1 1 0 0 1 3 11L3 7A1 1 0 0 1 4 6Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M6 12L6 20.5M18 12L18 20.5M4 20.5L8 20.5M16 20.5L20 20.5"/>',
} satisfies IconDrawing;

export default icon;
