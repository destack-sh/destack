import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled poker-chip core icon. */
const icon = {
    body: '<mask id="cut-poker-chip" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M16.5 12A4.5 4.5 0 1 1 7.5 12A4.5 4.5 0 1 1 16.5 12Z" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M12 3.5L12 6.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M12 17.5L12 20.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M3.5 12L6.5 12" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M17.5 12L20.5 12" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M6 6L8.1 8.1" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M18 6L15.9 8.1" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M6 18L8.1 15.9" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M18 18L15.9 15.9" stroke="#000"/></mask><g mask="url(#cut-poker-chip)"><path vector-effect="non-scaling-stroke" d="M20.5 12A8.5 8.5 0 1 1 3.5 12A8.5 8.5 0 1 1 20.5 12Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
