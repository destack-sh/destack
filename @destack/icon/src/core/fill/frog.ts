import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled frog core icon. */
const icon = {
    body: '<mask id="cut-frog" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M9.65 8.5A0.9 0.9 0 1 1 7.85 8.5A0.9 0.9 0 1 1 9.65 8.5Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M16.15 8.5A0.9 0.9 0 1 1 14.35 8.5A0.9 0.9 0 1 1 16.15 8.5Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M8.5 15.25C10.7 16.65 13.3 16.65 15.5 15.25" stroke="#000"/></mask><g mask="url(#cut-frog)"><path vector-effect="non-scaling-stroke" d="M4 15.5C4 13.1 5.15 11.45 6.7 10.6A3 3 0 1 1 11.6 8.4L12.4 8.4A3 3 0 1 1 17.3 10.6C18.85 11.45 20 13.1 20 15.5C20 18.5 16.4 20 12 20C7.6 20 4 18.5 4 15.5Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
