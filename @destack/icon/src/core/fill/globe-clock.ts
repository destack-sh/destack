import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled globe-clock core icon. */
const icon = {
    body: '<mask id="cut-globe-clock" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M3.5 12L11.5 12M12 3.5C9.9 5.8 8.75 8.65 8.75 12C8.75 15.35 9.9 18.2 12 20.5M12 3.5C14.1 5.8 15.25 8.65 15.25 12" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M18 16L18 18L19.25 19" stroke="#000"/></mask><g mask="url(#cut-globe-clock)"><path vector-effect="non-scaling-stroke" d="M12 20.5A8.5 8.5 0 1 1 20.5 12" fill="currentColor"/><path vector-effect="non-scaling-stroke" d="M22 18A4 4 0 1 1 14 18A4 4 0 1 1 22 18Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
