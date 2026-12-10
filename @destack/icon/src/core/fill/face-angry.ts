import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled face-angry core icon. */
const icon = {
    body: '<mask id="cut-face-angry" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M7.5 8L10.5 9.25" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M16.5 8L13.5 9.25" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M8.5 16.5C9.4 15.2 10.6 14.5 12 14.5C13.4 14.5 14.6 15.2 15.5 16.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M10.5 11A1 1 0 1 1 8.5 11A1 1 0 1 1 10.5 11ZM15.5 11A1 1 0 1 1 13.5 11A1 1 0 1 1 15.5 11Z" fill="#000" stroke="none"/></mask><g mask="url(#cut-face-angry)"><path vector-effect="non-scaling-stroke" d="M20.5 12A8.5 8.5 0 1 1 3.5 12A8.5 8.5 0 1 1 20.5 12Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
