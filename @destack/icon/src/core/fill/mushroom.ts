import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled mushroom core icon. */
const icon = {
    body: '<mask id="cut-mushroom" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M9.25 8.5A1.25 1.25 0 1 1 6.75 8.5A1.25 1.25 0 1 1 9.25 8.5Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M14.5 6.25A1.25 1.25 0 1 1 12 6.25A1.25 1.25 0 1 1 14.5 6.25Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M17.5 9.5A1 1 0 1 1 15.5 9.5A1 1 0 1 1 17.5 9.5Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-mushroom)"><path vector-effect="non-scaling-stroke" d="M3.5 12A8.5 8.5 0 0 1 20.5 12L3.5 12Z" fill="currentColor"/></g><path vector-effect="non-scaling-stroke" d="M9 12L9 18.5A2 2 0 0 0 11 20.5L13 20.5A2 2 0 0 0 15 18.5L15 12"/>',
} satisfies IconDrawing;

export default icon;
