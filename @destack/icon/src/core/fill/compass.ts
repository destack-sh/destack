import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled compass core icon. */
const icon = {
    body: '<mask id="cut-compass" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M15.5 8.5L13.4 13.4L8.5 15.5L10.6 10.6L15.5 8.5Z" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M15.5 8.5L13.4 13.4L10.6 10.6L15.5 8.5Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-compass)"><path vector-effect="non-scaling-stroke" d="M20.5 12A8.5 8.5 0 1 1 3.5 12A8.5 8.5 0 1 1 20.5 12Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
