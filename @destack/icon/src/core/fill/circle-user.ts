import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled circle-user core icon. */
const icon = {
    body: '<mask id="cut-circle-user" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M15 10A3 3 0 1 1 9 10A3 3 0 1 1 15 10Z" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M6.7 18.65C7.8 16.45 9.7 15.25 12 15.25C14.3 15.25 16.2 16.45 17.3 18.65" stroke="#000"/></mask><g mask="url(#cut-circle-user)"><path vector-effect="non-scaling-stroke" d="M20.5 12A8.5 8.5 0 1 1 3.5 12A8.5 8.5 0 1 1 20.5 12Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
