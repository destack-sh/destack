import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled globe-lock core icon. */
const icon = {
    body: '<mask id="cut-globe-lock" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M22.75 17.75a5 5 0 1 1 -10 0a5 5 0 1 1 10 0Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-globe-lock)"><mask id="cut-globe" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M3.5 12L20.5 12" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M12 3.5C9.9 5.8 8.75 8.65 8.75 12C8.75 15.35 9.9 18.2 12 20.5C14.1 18.2 15.25 15.35 15.25 12C15.25 8.65 14.1 5.8 12 3.5Z" stroke="#000"/></mask><g mask="url(#cut-globe)"><path vector-effect="non-scaling-stroke" d="M20.5 12A8.5 8.5 0 1 1 3.5 12A8.5 8.5 0 1 1 20.5 12Z" fill="currentColor"/></g></g><g transform="translate(17.75 17.75) scale(0.45) translate(-12 -12)"><path vector-effect="non-scaling-stroke" d="M6 10.5L18 10.5A1.5 1.5 0 0 1 19.5 12L19.5 19.5A1.5 1.5 0 0 1 18 21L6 21A1.5 1.5 0 0 1 4.5 19.5L4.5 12A1.5 1.5 0 0 1 6 10.5Z"/><path vector-effect="non-scaling-stroke" d="M12 14.5L12 17.5"/><path vector-effect="non-scaling-stroke" d="M8 10.5L8 7.5A4 4 0 0 1 16 7.5L16 10.5"/></g>',
} satisfies IconDrawing;

export default icon;
