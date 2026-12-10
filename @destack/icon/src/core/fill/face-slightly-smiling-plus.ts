import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled face-slightly-smiling-plus core icon. */
const icon = {
    body: '<mask id="cut-face-slightly-smiling-plus" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M22.75 17.75a5 5 0 1 1 -10 0a5 5 0 1 1 10 0Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-face-slightly-smiling-plus)"><mask id="cut-face-slightly-smiling" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M9 14.5C9.75 15.25 10.75 15.75 12 15.75C13.25 15.75 14.25 15.25 15 14.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M10 9.75A1 1 0 1 1 8 9.75A1 1 0 1 1 10 9.75ZM16 9.75A1 1 0 1 1 14 9.75A1 1 0 1 1 16 9.75Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-face-slightly-smiling)"><path vector-effect="non-scaling-stroke" d="M20.5 12A8.5 8.5 0 1 1 3.5 12A8.5 8.5 0 1 1 20.5 12Z" fill="currentColor"/></g></g><g transform="translate(17.75 17.75) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M12 5L12 19M5 12L19 12"/></g>',
} satisfies IconDrawing;

export default icon;
