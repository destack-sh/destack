import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled smile core icon. */
const icon = {
    body: '<mask id="cut-smile" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M8.5 14.5C9.4 15.8 10.6 16.5 12 16.5C13.4 16.5 14.6 15.8 15.5 14.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M10 9.75A1 1 0 1 1 8 9.75A1 1 0 1 1 10 9.75ZM16 9.75A1 1 0 1 1 14 9.75A1 1 0 1 1 16 9.75Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-smile)"><path vector-effect="non-scaling-stroke" d="M20.5 12A8.5 8.5 0 1 1 3.5 12A8.5 8.5 0 1 1 20.5 12Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
