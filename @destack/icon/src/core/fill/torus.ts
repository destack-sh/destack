import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled torus core icon. */
const icon = {
    body: '<mask id="cut-torus" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M8 11.75C9 10.75 10.5 10.25 12 10.25C13.5 10.25 15 10.75 16 11.75" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M9 11.25C9.8 11.85 10.9 12.25 12 12.25C13.1 12.25 14.2 11.85 15 11.25" stroke="#000"/></mask><g mask="url(#cut-torus)"><path vector-effect="non-scaling-stroke" d="M21.5 12C21.5 15.3 17.25 18 12 18C6.75 18 2.5 15.3 2.5 12C2.5 8.7 6.75 6 12 6C17.25 6 21.5 8.7 21.5 12Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
