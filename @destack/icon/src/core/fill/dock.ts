import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled dock core icon. */
const icon = {
    body: '<mask id="cut-dock" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M6.25 14.5L17.75 14.5A1.25 1.25 0 0 1 19 15.75L19 16.75A1.25 1.25 0 0 1 17.75 18L6.25 18A1.25 1.25 0 0 1 5 16.75L5 15.75A1.25 1.25 0 0 1 6.25 14.5Z" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M9.35 16.25A0.85 0.85 0 1 1 7.65 16.25A0.85 0.85 0 1 1 9.35 16.25Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M12.85 16.25A0.85 0.85 0 1 1 11.15 16.25A0.85 0.85 0 1 1 12.85 16.25Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M16.35 16.25A0.85 0.85 0 1 1 14.65 16.25A0.85 0.85 0 1 1 16.35 16.25Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-dock)"><path vector-effect="non-scaling-stroke" d="M4.5 3.5L19.5 3.5A2 2 0 0 1 21.5 5.5L21.5 18.5A2 2 0 0 1 19.5 20.5L4.5 20.5A2 2 0 0 1 2.5 18.5L2.5 5.5A2 2 0 0 1 4.5 3.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
