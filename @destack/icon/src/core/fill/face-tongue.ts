import type { IconDrawing } from "../../icon/icon.ts";

/** The SVG body of the filled face-tongue core icon. */
const icon = {
    body: '<mask id="cut-face-tongue" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path vector-effect="non-scaling-stroke" d="M0 0h24v24H0Z" fill="#fff" stroke="none"/><path vector-effect="non-scaling-stroke" d="M10 9.75A1 1 0 1 1 8 9.75A1 1 0 1 1 10 9.75Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M16 9.75A1 1 0 1 1 14 9.75A1 1 0 1 1 16 9.75Z" fill="#000" stroke="none"/><path vector-effect="non-scaling-stroke" d="M8.5 13.5L15.5 13.5" stroke="#000"/><path vector-effect="non-scaling-stroke" d="M10.5 13.5L10.5 15A1.5 1.5 0 0 0 13.5 15L13.5 13.5" stroke="#000"/></mask><g mask="url(#cut-face-tongue)"><path vector-effect="non-scaling-stroke" d="M20.5 12A8.5 8.5 0 1 1 3.5 12A8.5 8.5 0 1 1 20.5 12Z" fill="currentColor"/></g>',
} satisfies IconDrawing;

export default icon;
